import * as AwsClient from "@distilled.cloud/aws4signer/AwsClient";
import * as Output from "alchemy/Output";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import { Self } from "alchemy/Self";
import { sha256 } from "alchemy/Util/sha256";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import type * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as Redacted from "effect/Redacted";
import * as Stream from "effect/Stream";
import { AccountApiToken } from "../../ApiToken/AccountApiToken.ts";
import { CloudflareEnvironment } from "../../CloudflareEnvironment.ts";
import { requireLiveResource } from "../../HttpBindingDev.ts";
import type { Bucket } from "../Bucket.ts";
import {
  baseObject,
  readHttpMetadata,
  toBody,
  toR2Error,
  type HttpMetadata,
} from "../BucketHttp.ts";
import {
  R2Error,
  type GetOptions,
  type ListOptions,
  type Objects,
  type PutOptions,
  type R2Object,
} from "../BucketTypes.ts";
import type { ReadBucketClient } from "../ReadBucket.ts";
import type { S3CredentialsAccess, S3CredentialsValue } from "../S3Credentials.ts";
import { liveEndpoint, s3CredentialsPolicy } from "../S3CredentialsBinding.ts";
import type { WriteBucketClient } from "../WriteBucket.ts";

/**
 * The `*BucketHttp` clients, over R2's S3 API. They sign each request with
 * the bucket's `S3Credentials`, which are derived from an API token granted
 * the bucket-scoped `Workers R2 Storage Bucket Item Read`/`Write` groups. The
 * Cloudflare REST object API refuses those groups, so a token it accepts
 * would reach every bucket on the account.
 *
 * NOT exported from `index.ts`.
 */
type Credentials = Effect.Effect<S3CredentialsValue, never, RuntimeContext>;

/** Deleting more keys than this sends them in batches. */
const DELETE_CONCURRENCY = 16;

const objectUrl = (credentials: S3CredentialsValue, key?: string) =>
  `${credentials.endpoint.replace(/\/+$/, "")}/${encodeURIComponent(credentials.bucketName)}${
    key === undefined ? "" : `/${key.split("/").map(encodeURIComponent).join("/")}`
  }`;

/**
 * Send one signed S3 request. A response outside 2xx fails with an `R2Error`
 * carrying S3's `<Code>`, except the statuses in `allow`, which the caller
 * handles (a missing object is `404`).
 */
const send = (
  credentials: Credentials,
  request: HttpClientRequest.HttpClientRequest,
  allow: ReadonlyArray<number> = [],
): Effect.Effect<HttpClientResponse.HttpClientResponse, R2Error, RuntimeContext> =>
  Effect.gen(function* () {
    const creds = yield* credentials;
    const client = (yield* HttpClient.HttpClient).pipe(
      AwsClient.sign({
        credentials: {
          accessKeyId: creds.accessKeyId,
          secretAccessKey: Redacted.make(creds.secretAccessKey),
        },
        service: "s3",
        region: creds.region,
      }),
      HttpClient.retryTransient({ times: 3 }),
    );
    const response = yield* client.execute(request);
    if ((response.status >= 200 && response.status < 300) || allow.includes(response.status)) {
      return response;
    }
    const body = yield* response.text.pipe(Effect.orElseSucceed(() => ""));
    const code = xmlText(body, "Code") ?? `HTTP ${response.status}`;
    const message = xmlText(body, "Message") ?? body.slice(0, 200);
    return yield* new R2Error({ message: `${code}: ${message}`, cause: new Error(body || code) });
  }).pipe(
    Effect.mapError((error) => (error._tag === "R2Error" ? error : toR2Error(error))),
    Effect.provide(FetchHttpClient.layer),
  );

const XML_ENTITIES: Record<string, string> = {
  "&amp;": "&",
  "&lt;": "<",
  "&gt;": ">",
  "&quot;": '"',
  "&apos;": "'",
};
const decodeXml = (text: string) =>
  text
    .replace(/&#(\d+);/g, (_, n: string) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, n: string) => String.fromCodePoint(parseInt(n, 16)))
    .replace(/&(amp|lt|gt|quot|apos);/g, (entity) => XML_ENTITIES[entity] ?? entity);

/** The text of each `<tag>` element in `xml`, in order. */
const xmlAll = (xml: string, tag: string) =>
  Array.from(xml.matchAll(new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`, "g")), (m) => m[1]!);
const xmlText = (xml: string, tag: string) => {
  const found = xmlAll(xml, tag)[0];
  return found === undefined ? undefined : decodeXml(found);
};

const httpMetadataOf = (
  headers: HttpClientResponse.HttpClientResponse["headers"],
): HttpMetadata => ({
  contentType: headers["content-type"],
  contentEncoding: headers["content-encoding"],
  contentDisposition: headers["content-disposition"],
  contentLanguage: headers["content-language"],
  cacheControl: headers["cache-control"],
  cacheExpiry: headers.expires ? new Date(headers.expires) : undefined,
});

const customMetadataOf = (headers: HttpClientResponse.HttpClientResponse["headers"]) =>
  Object.fromEntries(
    Object.entries(headers)
      .filter(([name]) => name.startsWith("x-amz-meta-"))
      .map(([name, value]) => [name.slice("x-amz-meta-".length), value]),
  );

const objectOf = (key: string, response: HttpClientResponse.HttpClientResponse): R2Object => {
  const { headers } = response;
  const length = headers["content-length"];
  return baseObject(key, httpMetadataOf(headers), {
    size: length === undefined ? undefined : Number(length),
    etag: headers.etag,
    uploaded: headers["last-modified"] ? new Date(headers["last-modified"]) : undefined,
    storageClass: headers["x-amz-storage-class"],
    customMetadata: customMetadataOf(headers),
  });
};

const objectBodyOf = (key: string, response: HttpClientResponse.HttpClientResponse) => {
  // The body is a single-consumption stream: the caller may read it once,
  // through `body` or one of the buffering accessors.
  const consume = <A, E>(read: Effect.Effect<A, E>) => read.pipe(Effect.mapError(toR2Error));
  return {
    ...objectOf(key, response),
    body: response.stream.pipe(Stream.mapError(toR2Error)),
    bodyUsed: false,
    arrayBuffer: () => consume(response.arrayBuffer),
    bytes: () =>
      response.arrayBuffer.pipe(
        Effect.map((buffer) => new Uint8Array(buffer)),
        consume,
      ),
    text: () => consume(response.text),
    json: <T>() =>
      response.json.pipe(
        Effect.map((json) => json as T),
        consume,
      ),
    blob: () =>
      response.arrayBuffer.pipe(
        Effect.map((buffer) => new Blob([buffer])),
        consume,
      ),
  };
};

/** A {@link ReadBucketClient} over the S3 API. */
export const makeReadS3Client = (credentials: Credentials): ReadBucketClient => ({
  raw: Effect.die(
    new R2Error({
      message:
        "R2BucketBindingHttp does not expose a native `raw` Bucket; use the binary HTTP methods instead.",
      cause: new Error("unsupported"),
    }),
  ),
  head: (key: string) =>
    Effect.gen(function* () {
      const response = yield* send(
        credentials,
        HttpClientRequest.head(objectUrl(yield* credentials, key)),
        [404],
      );
      // Native R2 `head` resolves to `null` for a missing object.
      return response.status === 404 ? null : objectOf(key, response);
    }),
  get: ((key: string, _options?: GetOptions) =>
    Effect.gen(function* () {
      const response = yield* send(
        credentials,
        HttpClientRequest.get(objectUrl(yield* credentials, key)),
        [404],
      );
      // Native R2 `get` resolves to `null` for a missing object.
      return response.status === 404 ? null : objectBodyOf(key, response);
    })) as ReadBucketClient["get"],
  list: (options?: ListOptions) =>
    Effect.gen(function* () {
      const query: Record<string, string> = { "list-type": "2" };
      if (options?.prefix) query.prefix = options.prefix;
      if (options?.delimiter) query.delimiter = options.delimiter;
      if (options?.cursor) query["continuation-token"] = options.cursor;
      if (options?.startAfter) query["start-after"] = options.startAfter;
      if (options?.limit !== undefined) query["max-keys"] = String(options.limit);
      const response = yield* send(
        credentials,
        HttpClientRequest.get(objectUrl(yield* credentials)).pipe(
          HttpClientRequest.setUrlParams(query),
        ),
      );
      const xml = yield* response.text.pipe(Effect.mapError(toR2Error));
      const objects = xmlAll(xml, "Contents").map((entry) => {
        const size = xmlText(entry, "Size");
        const lastModified = xmlText(entry, "LastModified");
        return baseObject(
          xmlText(entry, "Key") ?? "",
          {},
          {
            size: size === undefined ? undefined : Number(size),
            etag: xmlText(entry, "ETag"),
            uploaded: lastModified ? new Date(lastModified) : undefined,
            storageClass: xmlText(entry, "StorageClass"),
          },
        );
      });
      const delimitedPrefixes = xmlAll(xml, "CommonPrefixes").flatMap(
        (prefixes) => xmlText(prefixes, "Prefix") ?? [],
      );
      const cursor = xmlText(xml, "NextContinuationToken");
      return (
        xmlText(xml, "IsTruncated") === "true" && cursor
          ? { objects, delimitedPrefixes, truncated: true, cursor }
          : { objects, delimitedPrefixes, truncated: false }
      ) as Objects;
    }),
});

/** A {@link WriteBucketClient} over the S3 API. */
export const makeWriteS3Client = (credentials: Credentials): WriteBucketClient => {
  const deleteOne = (key: string) =>
    Effect.gen(function* () {
      // S3 answers `204` whether or not the key existed, as the native
      // binding's `delete` resolves for a missing key.
      yield* send(credentials, HttpClientRequest.delete(objectUrl(yield* credentials, key)));
    });
  const unsupported = () =>
    Effect.die(
      new R2Error({
        message: "R2BucketBindingHttp does not support multipart uploads over the HTTP API.",
        cause: new Error("unsupported"),
      }),
    );
  return {
    put: ((
      key: string,
      value:
        | ReadableStream
        | ArrayBuffer
        | ArrayBufferView
        | string
        | null
        | Blob
        | Stream.Stream<Uint8Array, unknown>,
      options?: PutOptions,
    ) =>
      Effect.gen(function* () {
        const { body, contentLength } = yield* toBody(value);
        const meta = readHttpMetadata(options) ?? {};
        const custom =
          (options as { customMetadata?: Record<string, string> } | undefined)?.customMetadata ??
          {};
        const storageClass = (options as { storageClass?: string } | undefined)?.storageClass;
        const headers: Record<string, string> = {};
        if (meta.contentType) headers["content-type"] = meta.contentType;
        if (meta.contentEncoding) headers["content-encoding"] = meta.contentEncoding;
        if (meta.contentDisposition) headers["content-disposition"] = meta.contentDisposition;
        if (meta.contentLanguage) headers["content-language"] = meta.contentLanguage;
        if (meta.cacheControl) headers["cache-control"] = meta.cacheControl;
        if (storageClass) headers["x-amz-storage-class"] = storageClass;
        for (const [name, metaValue] of Object.entries(custom)) {
          headers[`x-amz-meta-${name}`] = metaValue;
        }
        const bytes =
          typeof body === "string"
            ? new TextEncoder().encode(body)
            : body instanceof Blob
              ? new Uint8Array(
                  yield* Effect.tryPromise({ try: () => body.arrayBuffer(), catch: toR2Error }),
                )
              : body instanceof ArrayBuffer
                ? new Uint8Array(body)
                : body;
        yield* send(
          credentials,
          HttpClientRequest.put(objectUrl(yield* credentials, key)).pipe(
            HttpClientRequest.setHeaders(headers),
            HttpClientRequest.bodyUint8Array(bytes, meta.contentType),
          ),
        );
        return baseObject(key, meta, {
          size: contentLength ?? bytes.byteLength,
          customMetadata: custom,
          storageClass,
          uploaded: DateTime.toDateUtc(yield* DateTime.now),
        });
      })) as WriteBucketClient["put"],
    delete: (keys: string | string[]) =>
      Array.isArray(keys)
        ? Effect.forEach(keys, deleteOne, { concurrency: DELETE_CONCURRENCY, discard: true })
        : deleteOne(keys),
    createMultipartUpload: unsupported,
    resumeMultipartUpload: unsupported,
  };
};

/**
 * The `*BucketHttp` binding for `access`, on any host (a Worker, or a host
 * outside Cloudflare such as a Lambda). Grants the host's
 * {@link AccountApiToken} the bucket's `Bucket Item` groups on this bucket
 * only (the same policy as `S3Credentials`), and signs with the S3
 * credentials R2 derives from that token: the access key id is the token id,
 * the secret access key the SHA-256 of its value.
 */
export const makeS3BucketBinding = <Client>(
  access: S3CredentialsAccess,
  makeClient: (credentials: Credentials) => Client,
) =>
  Effect.gen(function* () {
    const Token = yield* AccountApiToken;
    const self = yield* Self;

    return Effect.fn(function* (bucket: Bucket) {
      if (!globalThis.__ALCHEMY_RUNTIME__) yield* requireLiveResource(bucket);
      const token = yield* Token(`${self.LogicalId}Token`);
      if (!globalThis.__ALCHEMY_RUNTIME__) {
        const { accountId } = yield* CloudflareEnvironment.current;
        // The same binding id as `S3Credentials`, so both grants on one
        // bucket and access level collapse to one policy.
        yield* token.bind`Cloudflare.R2.S3Credentials(${bucket.LogicalId}, ${access})`({
          policies: [
            Output.all(bucket.bucketName, bucket.jurisdiction).pipe(
              Output.map(([bucketName, jurisdiction]) =>
                s3CredentialsPolicy(accountId, bucketName, jurisdiction, access),
              ),
            ),
          ],
        });
      }
      const tokenId = yield* token.tokenId;
      const value = yield* token.value;
      const accountId = yield* token.accountId;
      const bucketName = yield* bucket.bucketName;
      const jurisdiction = yield* bucket.jurisdiction;
      const credentials = yield* Effect.cached(
        Effect.gen(function* () {
          return {
            endpoint: liveEndpoint(yield* accountId, (yield* jurisdiction) as Bucket.Jurisdiction),
            bucketName: yield* bucketName,
            region: "auto",
            accessKeyId: yield* tokenId,
            secretAccessKey: yield* (yield* value).pipe(Redacted.value, sha256),
          } satisfies S3CredentialsValue;
        }),
      );
      return makeClient(credentials);
    });
  });

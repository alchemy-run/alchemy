import type * as r2 from "@distilled.cloud/cloudflare/r2";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import * as Effect from "effect/Effect";
import type * as HttpClient from "effect/http/HttpClient";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import type { Credentials } from "../Credentials.ts";
import { R2Error, type R2Object } from "./BucketTypes.ts";

/**
 * Auth for the R2 REST client builders, which the current-credentials
 * `*Local` layers use. The token-scoped `*Http` layers use the S3 API
 * instead (`internal/S3Bucket.ts`), since a bucket-scoped token can't call
 * the REST object API.
 */
export interface R2Auth {
  /** Provide credentials + HTTP client to a raw distilled R2 op. */
  authorize: <A, E>(
    eff: Effect.Effect<A, E, Credentials | HttpClient.HttpClient>,
  ) => Effect.Effect<A, E, RuntimeContext>;
  /** Resolve the Cloudflare account id. */
  accountId: Effect.Effect<string>;
}

export interface HttpScope {
  accountId: string;
  bucketName: string;
  jurisdiction: string | undefined;
}
/** Resolve the account, bucket, and jurisdiction once per operation. */
export const makeR2HttpScope = (
  accountId: Effect.Effect<string>,
  bucketName: Effect.Effect<string>,
  jurisdiction: Effect.Effect<string>,
): Effect.Effect<HttpScope> =>
  Effect.gen(function* () {
    const accountId_ = yield* accountId;
    const bucket = yield* bucketName;
    const j = yield* jurisdiction;
    return {
      accountId: accountId_,
      bucketName: bucket,
      jurisdiction: j === "default" ? undefined : j,
    };
  });

export const toR2Error = (error: unknown): R2Error =>
  new R2Error({
    message:
      typeof error === "object" && error !== null && "message" in error
        ? String((error as { message: unknown }).message)
        : "Unknown R2 error",
    cause: error instanceof Error ? error : new Error(String(error)),
  });

const stripQuotes = (etag: string | undefined): string | undefined =>
  etag === undefined ? undefined : etag.replace(/^"|"$/g, "");

export interface HttpMetadata {
  contentType?: string;
  contentEncoding?: string;
  contentDisposition?: string;
  contentLanguage?: string;
  cacheControl?: string;
  cacheExpiry?: Date;
}

/** Normalize the caller's `httpMetadata` option (object or `Headers`). */
export const readHttpMetadata = (
  options: { httpMetadata?: unknown } | undefined,
): HttpMetadata | undefined => {
  const meta = options?.httpMetadata;
  if (!meta) return undefined;
  if (meta instanceof Headers) {
    return {
      contentType: meta.get("content-type") ?? undefined,
      contentEncoding: meta.get("content-encoding") ?? undefined,
      contentDisposition: meta.get("content-disposition") ?? undefined,
      contentLanguage: meta.get("content-language") ?? undefined,
      cacheControl: meta.get("cache-control") ?? undefined,
    };
  }
  return meta as HttpMetadata;
};

/** Write an object's HTTP metadata onto a `Headers` instance. */
const applyHttpMetadata = (headers: Headers, meta: HttpMetadata): void => {
  if (meta.contentType) headers.set("content-type", meta.contentType);
  if (meta.contentEncoding) headers.set("content-encoding", meta.contentEncoding);
  if (meta.contentDisposition) headers.set("content-disposition", meta.contentDisposition);
  if (meta.contentLanguage) headers.set("content-language", meta.contentLanguage);
  if (meta.cacheControl) headers.set("cache-control", meta.cacheControl);
};

export const baseObject = (
  key: string,
  meta: HttpMetadata,
  attrs: {
    size?: number;
    etag?: string;
    uploaded?: Date;
    storageClass?: string;
    customMetadata?: Record<string, string>;
  },
): R2Object =>
  ({
    key,
    version: "",
    size: attrs.size ?? 0,
    etag: stripQuotes(attrs.etag) ?? "",
    httpEtag: attrs.etag ?? "",
    checksums: {},
    uploaded: attrs.uploaded ?? new Date(0),
    httpMetadata: meta,
    customMetadata: attrs.customMetadata ?? {},
    range: undefined,
    storageClass: attrs.storageClass ?? "Standard",
    writeHttpMetadata: (headers: Headers) => Effect.sync(() => applyHttpMetadata(headers, meta)),
  }) as unknown as R2Object;

/** Collect a put `value` into a body accepted by the R2 HTTP API. */
export const toBody = (
  value:
    | ReadableStream
    | ArrayBuffer
    | ArrayBufferView
    | string
    | null
    | Blob
    | Stream.Stream<Uint8Array, unknown>,
): Effect.Effect<
  { body: Blob | Uint8Array | ArrayBuffer | string; contentLength?: number },
  R2Error
> =>
  Effect.gen(function* () {
    if (value === null) return { body: new Uint8Array(0), contentLength: 0 };
    if (typeof value === "string") return { body: value };
    if (value instanceof Blob) return { body: value, contentLength: value.size };
    if (value instanceof ArrayBuffer) return { body: value, contentLength: value.byteLength };
    if (Stream.isStream(value) || value instanceof ReadableStream) {
      const readable = Stream.isStream(value) ? Stream.toReadableStream(value) : value;
      const buffer = yield* Effect.tryPromise({
        try: () => new Response(readable as any).arrayBuffer(),
        catch: toR2Error,
      });
      return { body: new Uint8Array(buffer), contentLength: buffer.byteLength };
    }
    const view = value as ArrayBufferView;
    const bytes = new Uint8Array(view.buffer, view.byteOffset, view.byteLength);
    return { body: bytes, contentLength: bytes.byteLength };
  });

/**
 * Matches a Cloudflare R2 bulk-delete error envelope whose `errors` array is
 * non-empty and contains only code `10007` (`NoSuchKey`).
 *
 * `CloudflareProtocol` matches error tags against `errors[0]`, so a mixed batch
 * containing a missing key (`10007`) alongside another failure (such as a locked
 * object) still decodes as `NoSuchKey`. Checking every entry ensures non-`10007`
 * failures are never swallowed.
 */
const isOnlyMissingKeyErrors = Schema.is(
  Schema.Struct({
    errors: Schema.NonEmptyArray(
      Schema.Struct({
        code: Schema.Literal(10007),
      }),
    ),
  }),
);

/**
 * Ignore `NoSuchKey` from `r2.bulkDeleteObjects` when every error entry in the
 * response envelope is code `10007` (key not found), re-failing on any mixed
 * batch or unexpected body shape.
 *
 * @internal
 */
export const ignoreMissingKeys = <A, R>(
  effect: Effect.Effect<A, r2.BulkDeleteObjectsError, R>,
): Effect.Effect<A | void, r2.BulkDeleteObjectsError, R> =>
  effect.pipe(
    Effect.catchTag("NoSuchKey", (err) =>
      isOnlyMissingKeyErrors(err.body) ? Effect.void : Effect.fail(err),
    ),
  );

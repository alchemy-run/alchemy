import { createHash } from "node:crypto";
import * as iamcredentials from "@distilled.cloud/gcp/iamcredentials_v1";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as GCPBindings from "../../GCPBindings.ts";
import { HOST_SERVICE_ACCOUNT } from "../../Host.ts";
import { grantFor } from "../../HttpBinding.ts";
import type { Bucket } from "../Bucket.ts";
import { SignedUrlFailed, type SignedObjectRequest } from "../SignGetObjectUrl.ts";

/**
 * Shared scaffolding for the Cloud Storage signed URL bindings
 * (`SignGetObjectUrl`, `SignPutObjectUrl`): V4 signing (`GOOG4-RSA-SHA256`)
 * where the signature comes from IAM Credentials `signBlob` as the runtime's
 * own service account, read from the metadata server. No key file.
 *
 * NOT exported from `index.ts`.
 */

const EMAIL_ENDPOINT =
  "http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/email";
const STORAGE_HOST = "storage.googleapis.com";
const DEFAULT_EXPIRES_IN = 900;
const MAX_EXPIRES_IN = 604_800;

/** RFC 3986 encoding, as V4 signing requires. */
const encode = (value: string) =>
  encodeURIComponent(value).replace(
    /[!'()*]/g,
    (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`,
  );

const sha256Hex = (value: string) => createHash("sha256").update(value, "utf8").digest("hex");

/** `20260102T030405Z` and `20260102` for a Unix time in millis. */
const timestamps = (millis: number) => {
  const iso = new Date(millis).toISOString().replace(/[-:]/g, "");
  const datetime = `${iso.slice(0, 15)}Z`;
  return { datetime, date: datetime.slice(0, 8) };
};

/** What one signed request covers, besides the bucket. */
export interface SignedUrlParts {
  readonly object: string;
  readonly expiresIn: number | undefined;
  /** Query parameters signed into the URL (`generation`, `response-*`). */
  readonly query: Record<string, string | undefined>;
  /** Headers the client must send, each covered by the signature. */
  readonly headers: Record<string, string | undefined>;
}

export const makeSignedUrlBinding = <I>(options: {
  /** Fully-qualified binding tag, e.g. `GCP.Storage.SignGetObjectUrl`. */
  readonly tag: string;
  readonly method: "GET" | "PUT";
  /** Bucket role the signer needs: a signed URL carries its permissions. */
  readonly role: string;
  readonly parts: (input: I) => SignedUrlParts;
}) =>
  Effect.gen(function* () {
    const bind = yield* GCPBindings.Bind;
    const http = yield* HttpClient.HttpClient;
    const signBlob = yield* GCPBindings.withCredentials(
      iamcredentials.signBlobProjectsServiceAccounts,
    );
    let ownEmail: string | undefined;

    const serviceAccountEmail = Effect.gen(function* () {
      if (ownEmail !== undefined) return ownEmail;
      const response = yield* http.execute(
        HttpClientRequest.get(EMAIL_ENDPOINT).pipe(
          HttpClientRequest.setHeader("Metadata-Flavor", "Google"),
        ),
      );
      const text = (yield* response.text).trim();
      if (response.status !== 200 || !text.includes("@")) {
        return yield* new SignedUrlFailed({
          message: `GCE metadata email endpoint returned HTTP ${response.status}`,
        });
      }
      ownEmail = text;
      return text;
    }).pipe(
      Effect.catchTag("HttpClientError", (cause) =>
        Effect.fail(
          new SignedUrlFailed({
            message: `GCE metadata email endpoint is unreachable: ${String(cause)}`,
            cause,
          }),
        ),
      ),
    );

    return Effect.fn(function* (bucket: Bucket) {
      yield* GCPBindings.requireServiceAccountHost(options.tag);
      if (!globalThis.__ALCHEMY_RUNTIME__) {
        yield* bind`${options.tag}(${bucket})`({
          iam: [
            grantFor({ role: options.role, on: "storage.bucket" }, bucket.bucketName),
            // signBlob as itself, and on no other account.
            {
              role: "roles/iam.serviceAccountTokenCreator",
              resource: {
                kind: "iam.serviceAccount",
                name: HOST_SERVICE_ACCOUNT,
              },
            },
          ],
        });
      }
      const bucketName = yield* bucket.bucketName;
      return Effect.fn(`${options.tag}(${bucket.LogicalId})`)(function* (input: I) {
        const parts = options.parts(input);
        const email = yield* serviceAccountEmail;
        const name = yield* bucketName;
        const now = yield* Clock.currentTimeMillis;
        const { datetime, date } = timestamps(now);
        const scope = `${date}/auto/storage/goog4_request`;
        const expiresIn = Math.min(
          Math.max(Math.floor(parts.expiresIn ?? DEFAULT_EXPIRES_IN), 1),
          MAX_EXPIRES_IN,
        );
        const headers: Record<string, string> = {};
        for (const [key, value] of Object.entries(parts.headers)) {
          if (value !== undefined) headers[key.toLowerCase()] = value.trim();
        }
        const signed = { ...headers, host: STORAGE_HOST };
        const signedNames = Object.keys(signed).sort();
        const params: Record<string, string> = {
          "X-Goog-Algorithm": "GOOG4-RSA-SHA256",
          "X-Goog-Credential": `${email}/${scope}`,
          "X-Goog-Date": datetime,
          "X-Goog-Expires": String(expiresIn),
          "X-Goog-SignedHeaders": signedNames.join(";"),
        };
        for (const [key, value] of Object.entries(parts.query)) {
          if (value !== undefined) params[key] = value;
        }
        const query = Object.keys(params)
          .sort()
          .map((key) => `${encode(key)}=${encode(params[key]!)}`)
          .join("&");
        const path = `/${name}/${parts.object.split("/").map(encode).join("/")}`;
        const canonicalRequest = [
          options.method,
          path,
          query,
          ...signedNames.map((key) => `${key}:${signed[key as keyof typeof signed]}`),
          "",
          signedNames.join(";"),
          "UNSIGNED-PAYLOAD",
        ].join("\n");
        const stringToSign = [
          "GOOG4-RSA-SHA256",
          datetime,
          scope,
          yield* Effect.sync(() => sha256Hex(canonicalRequest)),
        ].join("\n");
        const result = yield* signBlob({
          payload: yield* Effect.sync(() => Buffer.from(stringToSign, "utf8").toString("base64")),
          name: `projects/-/serviceAccounts/${email}`,
        });
        if (result.signedBlob === undefined) {
          return yield* new SignedUrlFailed({
            message: "IAM Credentials signBlob returned no signature",
          });
        }
        const signature = yield* Effect.sync(() =>
          Buffer.from(result.signedBlob!, "base64").toString("hex"),
        );
        return {
          method: options.method,
          url: `https://${STORAGE_HOST}${path}?${query}&X-Goog-Signature=${signature}`,
          headers,
        } satisfies SignedObjectRequest;
      });
    });
  });

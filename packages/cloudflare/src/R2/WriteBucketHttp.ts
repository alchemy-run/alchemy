import * as r2 from "@distilled.cloud/cloudflare/r2";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import {
  baseObject,
  makeR2HttpScope,
  readHttpMetadata,
  toBody,
  toR2Error,
  type R2Auth,
} from "./BucketHttp.ts";
import { R2Error, type PutOptions } from "./BucketTypes.ts";
import { makeS3BucketBinding, makeWriteS3Client } from "./internal/S3Bucket.ts";
import { WriteBucket, type WriteBucketClient } from "./WriteBucket.ts";

/**
 * HTTP-backed implementation of the {@link WriteBucket} binding, over R2's S3 API.
 *
 * It mints an {@link AccountApiToken} granted `Workers R2 Storage Bucket Item Write` on this bucket
 * only, and signs each request with the S3 credentials R2 derives from it.
 */
export const WriteBucketHttp = Layer.effect(
  WriteBucket,
  Effect.suspend(() => makeS3BucketBinding("write", makeWriteS3Client)),
);

/** R2's bulk delete endpoint accepts 1 to 1,000 keys per request. */
const BULK_DELETE_MAX_KEYS = 1000;

/** Build the write half of the HTTP-backed {@link ReadWrite} client. */
export const makeWriteR2HttpClient = (
  auth: R2Auth,
  bucketName: Effect.Effect<string>,
  jurisdiction: Effect.Effect<string>,
): WriteBucketClient => {
  const authorize = auth.authorize;
  const scope = makeR2HttpScope(auth.accountId, bucketName, jurisdiction);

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
      scope.pipe(
        Effect.flatMap(({ accountId, bucketName, jurisdiction }) =>
          toBody(value).pipe(
            Effect.flatMap(({ body, contentLength }) => {
              const meta = readHttpMetadata(options);
              return authorize(
                r2.putObject({
                  accountId,
                  bucketName,
                  objectName: key,
                  jurisdiction,
                  body,
                  contentType: meta?.contentType,
                  contentEncoding: meta?.contentEncoding,
                  contentDisposition: meta?.contentDisposition,
                  contentLanguage: meta?.contentLanguage,
                  cacheControl: meta?.cacheControl,
                  contentLength: options?.contentLength ?? contentLength ?? undefined,
                  cfR2StorageClass: (options as { storageClass?: string } | undefined)
                    ?.storageClass,
                }),
              ).pipe(
                Effect.map(() =>
                  baseObject(key, meta ?? {}, {
                    size: contentLength,
                    customMetadata: (
                      options as { customMetadata?: Record<string, string> } | undefined
                    )?.customMetadata,
                    storageClass: (options as { storageClass?: string } | undefined)?.storageClass,
                    uploaded: new Date(),
                  }),
                ),
              );
            }),
          ),
        ),
        Effect.mapError(toR2Error),
      )) as any,
    delete: (keys: string | string[]) => {
      if (Array.isArray(keys) && keys.length === 0) {
        return Effect.void;
      }
      return scope.pipe(
        Effect.flatMap(({ accountId, bucketName, jurisdiction }) =>
          Array.isArray(keys)
            ? Effect.forEach(
                Arr.chunksOf(keys, BULK_DELETE_MAX_KEYS),
                (chunk) =>
                  authorize(
                    r2.bulkDeleteObjects({
                      accountId,
                      bucketName,
                      jurisdiction,
                      body: chunk,
                    }),
                  ),
                { discard: true },
              ).pipe(Effect.mapError(toR2Error))
            : authorize(
                r2.deleteObject({
                  accountId,
                  bucketName,
                  objectName: keys,
                  jurisdiction,
                }),
              ).pipe(
                Effect.asVoid,
                // The native binding's `delete` is idempotent — deleting a
                // key that isn't there resolves. Keep the HTTP client at
                // parity instead of surfacing R2's `NoSuchKey`.
                Effect.catchTag("NoSuchKey", () => Effect.void),
                Effect.mapError(toR2Error),
              ),
        ),
      );
    },
    createMultipartUpload: () =>
      Effect.die(
        new R2Error({
          message: "R2BucketBindingHttp does not support multipart uploads over the HTTP API.",
          cause: new Error("unsupported"),
        }),
      ),
    resumeMultipartUpload: () =>
      Effect.die(
        new R2Error({
          message: "R2BucketBindingHttp does not support multipart uploads over the HTTP API.",
          cause: new Error("unsupported"),
        }),
      ),
  };
};

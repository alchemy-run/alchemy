import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import type { R2Auth } from "./BucketHttp.ts";
import { makeS3BucketBinding, makeReadS3Client, makeWriteS3Client } from "./internal/S3Bucket.ts";
import { makeReadR2HttpClient } from "./ReadBucketHttp.ts";
import { ReadWriteBucket, type ReadWriteBucketClient } from "./ReadWriteBucket.ts";
import { makeWriteR2HttpClient } from "./WriteBucketHttp.ts";

/**
 * HTTP-backed implementation of the {@link ReadWriteBucket} binding, over R2's S3 API.
 *
 * It mints an {@link AccountApiToken} granted `Workers R2 Storage Bucket Item Read` and
 * `Workers R2 Storage Bucket Item Write` on this bucket
 * only, and signs each request with the S3 credentials R2 derives from it.
 */
export const ReadWriteBucketHttp = Layer.effect(
  ReadWriteBucket,
  Effect.suspend(() =>
    makeS3BucketBinding("read-write", (credentials) => ({
      ...makeReadS3Client(credentials),
      ...makeWriteS3Client(credentials),
    })),
  ),
);

/** Build the HTTP-backed {@link ReadWrite} over a bound token + bucket. */
export const makeReadWriteR2HttpClient = (
  auth: R2Auth,
  bucketName: Effect.Effect<string>,
  jurisdiction: Effect.Effect<string>,
): ReadWriteBucketClient =>
  ({
    ...makeReadR2HttpClient(auth, bucketName, jurisdiction),
    ...makeWriteR2HttpClient(auth, bucketName, jurisdiction),
  }) satisfies ReadWriteBucketClient;

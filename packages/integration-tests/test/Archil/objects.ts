import * as S3 from "@distilled.cloud/s3";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";

/**
 * A disk file as UTF-8 text, read over the disk's S3-compatible API. The
 * bucket is the disk id, or `<disk>.<branch>` for a branch. Provide
 * `Objects.layerS3()` or `Objects.layerS3Keys(...)`.
 */
export const getObjectText = (Bucket: string, Key: string) =>
  S3.getObject({ Bucket, Key }).pipe(
    Effect.flatMap((object) => Stream.runCollect(object.Body ?? Stream.empty)),
    Effect.map((chunks) => Buffer.concat(chunks).toString("utf8")),
  );

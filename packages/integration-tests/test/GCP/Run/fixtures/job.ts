import * as GCP from "@alchemy.run/gcp";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";

export const MARKER_OBJECT = "marker.txt";
/** Object the job writes through its Cloud Storage FUSE mount. */
export const MOUNTED_OBJECT = "mounted.txt";
/** Where the job mounts the marker bucket and its in-memory scratch volume. */
export const BUCKET_PATH = "/mnt/bucket";
export const SCRATCH_PATH = "/mnt/scratch";

/** Bucket the job writes to; the test reads it back. */
export const MarkerBucket = GCP.Storage.Bucket("JobRunMarker", {
  forceDestroy: true,
});

/**
 * Effect-native Cloud Run Job whose `run` entry stages a file in an
 * in-memory volume, copies it into the bucket through a Cloud Storage
 * mount, and writes a marker object over the JSON API.
 * Deployed from {@link ../Job.test.ts}.
 */
export default class MarkerJob extends GCP.Run.Job<MarkerJob>()(
  "MarkerJob",
  {
    main: import.meta.url,
    location: "us-central1",
  },
  Effect.gen(function* () {
    const bucket = yield* MarkerBucket;
    const putObject = yield* GCP.Storage.PutObject(bucket);
    const mounted = yield* GCP.Storage.MountBucket(bucket, { path: BUCKET_PATH });
    const scratch = yield* GCP.Run.MountInMemoryVolume({ path: SCRATCH_PATH });
    const fs = yield* FileSystem.FileSystem;
    return {
      run: Effect.gen(function* () {
        yield* fs.writeFileString(`${scratch.path}/staged.txt`, "staged in memory");
        const staged = yield* fs.readFileString(`${scratch.path}/staged.txt`);
        yield* fs.writeFileString(`${mounted.path}/${MOUNTED_OBJECT}`, staged);
        yield* putObject({ name: MARKER_OBJECT, body: "ran" });
      }).pipe(Effect.orDie),
    };
  }).pipe(
    Effect.provide(
      Layer.mergeAll(
        GCP.Storage.PutObjectHttp,
        GCP.Storage.MountBucketLive,
        GCP.Run.MountInMemoryVolumeLive,
      ),
    ),
  ),
) {}

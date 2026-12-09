import * as Binding from "alchemy/Binding";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { bindMount } from "../internal/Mount.ts";
import type { MountedVolume } from "../Run/MountInMemoryVolume.ts";
import type { Bucket } from "./Bucket.ts";

export interface MountBucketOptions {
  /** Absolute path in the container the bucket is mounted at, e.g. `/data`. */
  path: string;
  /**
   * Mount read-only. The runtime service account is granted
   * `roles/storage.objectViewer` instead of `roles/storage.objectUser`.
   * @default false
   */
  readOnly?: boolean;
  /**
   * Cloud Storage FUSE flags, e.g. `["implicit-dirs", "only-dir=reports"]`.
   */
  mountOptions?: string[];
}

/**
 * Mount a Cloud Storage bucket into the Cloud Run service, job or worker
 * pool this program runs in, with Cloud Storage FUSE: objects appear as
 * files under `path`. The runtime service account is granted
 * `roles/storage.objectUser` on the bucket (`roles/storage.objectViewer`
 * with `readOnly`).
 *
 * ### Mount a bucket
 * **Example:** A job that reads uploads from a bucket
 * ```typescript
 * export class Index extends GCP.Run.Job<Index>()(
 *   "Index",
 *   { main: import.meta.url },
 *   Effect.gen(function* () {
 *     const uploads = yield* GCP.Storage.MountBucket(Uploads, { path: "/uploads", readOnly: true });
 *     const fs = yield* FileSystem.FileSystem;
 *     return {
 *       run: fs.readDirectory(uploads.path).pipe(Effect.asVoid, Effect.orDie),
 *     };
 *   }).pipe(Effect.provide(GCP.Storage.MountBucketLive)),
 * ) {}
 * ```
 *
 * @binding
 * @category Storage
 */
export interface MountBucket extends Binding.Service<
  MountBucket,
  "GCP.Storage.MountBucket",
  (bucket: Bucket, options: MountBucketOptions) => Effect.Effect<MountedVolume>
> {}

export const MountBucket = Binding.Service<MountBucket>("GCP.Storage.MountBucket", {
  local: true,
});

/**
 * {@link MountBucket}: attaches a Cloud Storage volume and the bucket grant
 * to the host at deploy time; at runtime it returns the mount path.
 *
 * @layer
 * @provides GCP.Storage.MountBucket
 * @category Storage
 */
export const MountBucketLive = Layer.succeed(
  MountBucket,
  Effect.fn("GCP.Storage.MountBucket")(function* (bucket: Bucket, options: MountBucketOptions) {
    if (!globalThis.__ALCHEMY_RUNTIME__) {
      yield* bindMount({
        binding: "GCP.Storage.MountBucket",
        target: bucket,
        volume: {
          source: {
            gcs: {
              bucket: bucket.bucketName,
              readOnly: options.readOnly,
              mountOptions: options.mountOptions,
            },
          },
          mountPath: options.path,
        },
        iam: [
          {
            role: options.readOnly ? "roles/storage.objectViewer" : "roles/storage.objectUser",
            resource: { kind: "storage.bucket", name: bucket.bucketName },
          },
        ],
      });
    }
    return { path: options.path };
  }),
);

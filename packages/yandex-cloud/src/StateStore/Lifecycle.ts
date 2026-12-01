import * as S3 from "@distilled.cloud/s3";
import * as AwsCompatible from "@distilled.cloud/yandex-cloud/AwsCompatible";
import * as storage from "@distilled.cloud/yandex-cloud/storage_bucket";
import type { StateStoreImpl, StateStoreLifecycle } from "alchemy/Contributions";
import * as Provisioning from "alchemy/State/Provisioning";
import * as Effect from "effect/Effect";
import * as Schedule from "effect/Schedule";
import { YandexCloudEnvironment } from "../Environment.ts";
import { waitOperation } from "../Operation.ts";
import {
  createStateBucketName,
  provisionStateBucket,
  state,
  stateBucketExists,
  stateEnvironment,
} from "./State.ts";

/**
 * Ensure a state bucket (by default the folder's) with the settings first
 * use would give it.
 */
const bootstrapStateBucket = Effect.fn("YandexCloud.state.bootstrap")(function* (name?: string) {
  const { folderId, cloudId } = yield* YandexCloudEnvironment.current;
  if (name !== undefined) yield* Provisioning.storeName(name);
  const bucketName = createStateBucketName(folderId, name);
  const existed = yield* stateBucketExists(bucketName);
  yield* provisionStateBucket(bucketName, folderId);
  return { folderId, cloudId, bucketName, existed };
});

/** Delete every object version and delete marker in `bucket`, page by page. */
const deleteAllVersions = (bucket: string) =>
  Effect.gen(function* () {
    let keyMarker: string | undefined;
    let versionIdMarker: string | undefined;
    while (true) {
      const page = yield* S3.listObjectVersions({
        Bucket: bucket,
        KeyMarker: keyMarker,
        VersionIdMarker: versionIdMarker,
      });
      const versions = [...(page.Versions ?? []), ...(page.DeleteMarkers ?? [])];
      yield* Effect.forEach(
        versions,
        (version) =>
          version.Key === undefined
            ? Effect.void
            : S3.deleteObject({ Bucket: bucket, Key: version.Key, VersionId: version.VersionId }),
        { concurrency: 16, discard: true },
      );
      if (!page.IsTruncated) return;
      keyMarker = page.NextKeyMarker;
      versionIdMarker = page.NextVersionIdMarker;
    }
  });

/**
 * Empty and delete a state bucket (by default the folder's), every object
 * version included. A missing bucket is not an error.
 */
const teardownStateBucket = Effect.fn("YandexCloud.state.teardown")(function* (name?: string) {
  const { folderId } = yield* YandexCloudEnvironment.current;
  if (name !== undefined) yield* Provisioning.storeName(name);
  const bucketName = createStateBucketName(folderId, name);
  if (!(yield* stateBucketExists(bucketName))) {
    return { bucketName, deleted: false };
  }
  yield* deleteAllVersions(bucketName).pipe(Effect.provide(AwsCompatible.layerS3()));
  const started = yield* storage.deleteBucket({ name: bucketName }).pipe(
    // Deleted objects can take a moment to stop counting against the bucket.
    Effect.retry({
      while: (error) => error._tag === "Conflict" || error._tag === "BadRequest",
      schedule: Schedule.exponential("500 millis"),
      times: 6,
    }),
  );
  yield* waitOperation(started, { timeout: "2 minutes" });
  return { bucketName, deleted: true };
});

/** The Yandex Cloud environment of the profile core runs the operation under. */
const environment = stateEnvironment();

/** The Object Storage state store's options. */
export interface YandexCloudStateStoreOptions {
  /** A store other than the default, by name. */
  readonly name?: string;
}

/**
 * The Object Storage state store's lifecycle, for `alchemy state`. The
 * store also creates its bucket on first use, so bootstrapping is only
 * needed to provision it ahead of time (CI).
 */
export const lifecycle: StateStoreLifecycle<YandexCloudStateStoreOptions> = {
  bootstrap: ({ name }) =>
    bootstrapStateBucket(name).pipe(
      Effect.map(({ bucketName, folderId, existed }) => ({
        status: existed ? ("adopted" as const) : ("created" as const),
        store: bucketName,
        location: { account: folderId, region: AwsCompatible.REGION },
      })),
      Effect.provide(environment),
    ),
  teardown: ({ name }) =>
    teardownStateBucket(name).pipe(
      Effect.map(({ bucketName, deleted }) => ({ deleted: deleted ? [bucketName] : [] })),
      Effect.provide(environment),
    ),
};

/** The state store Yandex Cloud contributes. */
export const stateStore: StateStoreImpl<YandexCloudStateStoreOptions> = {
  layer: (options) => state({ name: options?.name }),
  lifecycle,
};

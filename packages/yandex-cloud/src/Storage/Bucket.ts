import * as S3 from "@distilled.cloud/s3";
import * as AwsCompatible from "@distilled.cloud/yandex-cloud/AwsCompatible";
import * as storage from "@distilled.cloud/yandex-cloud/storage_bucket";
import { Unowned } from "alchemy/AdoptPolicy";
import { isResolved } from "alchemy/Diff";
import { createPhysicalName } from "alchemy/PhysicalName";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as Schedule from "effect/Schedule";
import * as Stream from "effect/Stream";
import { YandexCloudEnvironment } from "../Environment.ts";
import {
  desiredLabels,
  diffLabels,
  hasAlchemyLabels,
  isAlchemyOwned,
  stripInternalLabels,
} from "../Labels.ts";
import { waitOperation } from "../Operation.ts";
import type { Providers } from "../Providers.ts";

export type BucketName = string;

export interface BucketProps {
  /**
   * Name of the bucket. Bucket names are global across Yandex Cloud: 3-63
   * lowercase letters, digits, hyphens and dots. If omitted, a unique name
   * is generated from the stack, stage and logical id. Changing it
   * replaces the bucket.
   */
  bucketName?: string;
  /**
   * Whether to delete every object (and object version) when the bucket is
   * destroyed. Without it, destroying a bucket that still holds objects
   * fails, so data is never removed by accident.
   * @default false
   */
  forceDestroy?: boolean;
  /**
   * Object versioning. Once enabled it can only be suspended, not disabled.
   * @default versioning stays off
   */
  versioning?: "Enabled" | "Suspended";
  /**
   * Storage class new objects get when the upload names none: `STANDARD`,
   * `COLD` or `ICE`. Only `STANDARD` is in the free tier.
   * @default "STANDARD"
   */
  defaultStorageClass?: "STANDARD" | "COLD" | "ICE";
  /**
   * Maximum size of the bucket in bytes; uploads past it fail.
   * @default no limit
   */
  maxSize?: number;
  /**
   * Anonymous (unauthenticated) access. Everything is private by default.
   */
  anonymousAccess?: {
    /** Anyone may read objects. */
    read?: boolean;
    /** Anyone may list objects. */
    list?: boolean;
    /** Anyone may read the bucket's settings. */
    configRead?: boolean;
  };
  /**
   * User-defined tags. Alchemy's ownership tags are merged in
   * automatically.
   */
  tags?: Record<string, string>;
}

export interface Bucket extends Resource<
  "YandexCloud.Storage.Bucket",
  BucketProps,
  {
    /** The name of the bucket. */
    bucketName: BucketName;
    /** The bucket's resource id, which its access bindings are keyed by. */
    bucketId: string;
    /** The folder the bucket belongs to. */
    folderId: string;
    /** The bucket's S3 endpoint host, `<bucket>.storage.yandexcloud.net`. */
    bucketDomainName: `${BucketName}.storage.yandexcloud.net`;
    /** The versioning state of the bucket. */
    versioning: "Enabled" | "Suspended" | "Disabled";
    /** The default storage class. */
    defaultStorageClass: string;
    /** User-defined tags (Alchemy's ownership tags stripped). */
    tags: Record<string, string>;
  },
  never,
  Providers,
  BucketLookup
> {}

/**
 * Props for {@link Bucket.lookup}: find a bucket this stack doesn't
 * manage, by its name.
 */
export interface BucketLookup {
  /** The name of the existing bucket. */
  bucketName: string;
}

/**
 * A Yandex Object Storage bucket.
 *
 * Objects are read and written through Object Storage's S3-compatible API.
 * Bind a capability named after the Object Storage role it grants
 * (`BucketViewer`, `BucketUploader`, `BucketEditor`, …) to a function to
 * give its service account exactly that role on this one bucket.
 *
 * ### Creating a Bucket
 * **Example:** Private bucket with a generated name
 * ```typescript
 * const bucket = yield* YandexCloud.Storage.Bucket("Uploads", {});
 * ```
 *
 * **Example:** Versioned bucket that empties itself on destroy
 * ```typescript
 * const bucket = yield* YandexCloud.Storage.Bucket("Uploads", {
 *   versioning: "Enabled",
 *   forceDestroy: true,
 *   tags: { team: "media" },
 * });
 * ```
 *
 * ### Looking up an existing bucket
 * **Example:** Reference a bucket created elsewhere
 * ```typescript
 * const assets = YandexCloud.Storage.Bucket.lookup({ bucketName: "acme-assets" });
 * ```
 *
 * @resource
 */
export const Bucket = Resource<Bucket>("YandexCloud.Storage.Bucket");

/** The bucket did not show up after it was created. */
export class BucketNotResolved extends Data.TaggedError("YandexCloud.Storage.BucketNotResolved")<{
  readonly bucketName: string;
}> {}

const VERSIONING = {
  Enabled: "VERSIONING_ENABLED",
  Suspended: "VERSIONING_SUSPENDED",
} as const;

const versioningOf = (value: string | undefined): Bucket["Attributes"]["versioning"] =>
  value === "VERSIONING_ENABLED"
    ? "Enabled"
    : value === "VERSIONING_SUSPENDED"
      ? "Suspended"
      : "Disabled";

const tagsOf = (tags: ReadonlyArray<storage.Tag> | undefined): Record<string, string> =>
  Object.fromEntries(
    (tags ?? []).filter((tag) => tag.key !== undefined).map((tag) => [tag.key!, tag.value ?? ""]),
  );

const tagList = (tags: Record<string, string>) =>
  Object.entries(tags)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([key, value]) => ({ key, value }));

const toAttrs = (bucket: storage.Bucket): Bucket["Attributes"] => ({
  bucketName: bucket.name,
  // `getBucket` answers without `id`; `resourceId` is what access bindings key on.
  bucketId: bucket.resourceId || bucket.id,
  folderId: bucket.folderId,
  bucketDomainName: `${bucket.name}.storage.yandexcloud.net`,
  versioning: versioningOf(bucket.versioning),
  defaultStorageClass: bucket.defaultStorageClass,
  tags: stripInternalLabels(tagsOf(bucket.tags)),
});

const toBucketName = (id: string, props: { bucketName?: string } = {}) =>
  props.bucketName
    ? Effect.succeed(props.bucketName)
    : createPhysicalName({ id, maxLength: 63, lowercase: true });

/** The bucket, or `undefined` when it does not exist. */
const getBucket = (name: string) =>
  // The full view includes the tags ownership is checked on.
  storage
    .getBucket({ name, view: "VIEW_FULL" })
    .pipe(Effect.catchTag("NotFound", () => Effect.undefined));

/** Delete every object version and delete marker in the bucket. */
const deleteAllObjects = (bucket: string) =>
  Effect.gen(function* () {
    let keyMarker: string | undefined;
    let versionIdMarker: string | undefined;
    while (true) {
      const page = yield* S3.listObjectVersions({
        Bucket: bucket,
        KeyMarker: keyMarker,
        VersionIdMarker: versionIdMarker,
      });
      const versions = [...(page.Versions ?? []), ...(page.DeleteMarkers ?? [])].filter(
        (version) => version.Key !== undefined,
      );
      if (versions.length > 0) {
        yield* S3.deleteObjects({
          Bucket: bucket,
          Delete: {
            Objects: versions.map((version) => ({
              Key: version.Key!,
              VersionId: version.VersionId,
            })),
            Quiet: true,
          },
        });
      }
      if (!page.IsTruncated) return;
      keyMarker = page.NextKeyMarker;
      versionIdMarker = page.NextVersionIdMarker;
    }
  }).pipe(Effect.provide(AwsCompatible.layerS3()));

export const BucketProvider = () =>
  Provider.effect(
    Bucket,
    Effect.gen(function* () {
      return {
        stables: ["bucketName", "bucketId", "folderId", "bucketDomainName"],

        diff: Effect.fn(function* ({ id, olds, news = {} }) {
          if (!isResolved(news)) return undefined;
          if ((yield* toBucketName(id, olds ?? {})) !== (yield* toBucketName(id, news))) {
            return { action: "replace" } as const;
          }
          return undefined;
        }),

        list: () =>
          Effect.gen(function* () {
            const { folderId } = yield* YandexCloudEnvironment.current;
            const buckets = yield* storage.listBuckets.items({ folderId }).pipe(
              Stream.runCollect,
              Effect.map((chunk) => Array.from(chunk)),
            );
            return buckets
              .filter((bucket) => isAlchemyOwned(tagsOf(bucket.tags)))
              .map((bucket) => toAttrs(bucket));
          }),

        lookup: Effect.fn(function* ({ bucketName }) {
          const found = yield* getBucket(bucketName);
          return found === undefined ? undefined : toAttrs(found);
        }),

        read: Effect.fn(function* ({ id, olds, output }) {
          const bucketName = output?.bucketName ?? (yield* toBucketName(id, olds ?? {}));
          const found = yield* getBucket(bucketName);
          if (found === undefined) return undefined;
          const attrs = toAttrs(found);
          return (yield* hasAlchemyLabels(id, tagsOf(found.tags))) ? attrs : Unowned(attrs);
        }),

        reconcile: Effect.fn(function* ({ id, news = {}, output, session }) {
          const { folderId } = yield* YandexCloudEnvironment.current;
          const bucketName = output?.bucketName ?? (yield* toBucketName(id, news));
          const tags = yield* desiredLabels(id, news.tags);
          const anonymousAccessFlags = {
            read: news.anonymousAccess?.read ?? false,
            list: news.anonymousAccess?.list ?? false,
            configRead: news.anonymousAccess?.configRead ?? false,
          };
          const defaultStorageClass = news.defaultStorageClass ?? "STANDARD";

          // Observe.
          let bucket = yield* getBucket(bucketName);

          // Ensure — create when missing; a lost create race reads as a
          // conflict, after which the bucket is observed like any other.
          if (bucket === undefined) {
            const started = yield* storage
              .createBucket({
                name: bucketName,
                folderId,
                defaultStorageClass,
                anonymousAccessFlags,
                tags: tagList(tags),
                ...(news.maxSize === undefined ? {} : { maxSize: String(news.maxSize) }),
                ...(news.versioning === undefined
                  ? {}
                  : { versioning: VERSIONING[news.versioning] }),
              })
              .pipe(Effect.catchTag("Conflict", () => Effect.undefined));
            if (started !== undefined) yield* waitOperation(started, { timeout: "2 minutes" });
            bucket = yield* getBucket(bucketName).pipe(
              // A new bucket can take a moment to read back.
              Effect.repeat({
                schedule: Schedule.spaced("1 second"),
                until: (found) => found !== undefined,
                times: 10,
              }),
            );
            if (bucket === undefined) return yield* new BucketNotResolved({ bucketName });
          }

          // Sync — every mutable setting against the observed bucket, in
          // one update with a mask of what differs.
          const observedTags = tagsOf(bucket.tags);
          const { upsert, removed } = diffLabels(observedTags, tags);
          const observedFlags = bucket.anonymousAccessFlags ?? {};
          const mask: string[] = [];
          if (
            (observedFlags.read ?? false) !== anonymousAccessFlags.read ||
            (observedFlags.list ?? false) !== anonymousAccessFlags.list ||
            (observedFlags.configRead ?? false) !== anonymousAccessFlags.configRead
          ) {
            mask.push("anonymousAccessFlags");
          }
          if (bucket.defaultStorageClass !== defaultStorageClass) {
            mask.push("defaultStorageClass");
          }
          const desiredMaxSize = String(news.maxSize ?? 0);
          if ((bucket.maxSize || "0") !== desiredMaxSize) mask.push("maxSize");
          if (news.versioning !== undefined && bucket.versioning !== VERSIONING[news.versioning]) {
            mask.push("versioning");
          }
          if (upsert.length > 0 || removed.length > 0) mask.push("tags");
          if (mask.length > 0) {
            const started = yield* storage.updateBucket({
              name: bucketName,
              updateMask: mask.join(","),
              anonymousAccessFlags,
              defaultStorageClass,
              maxSize: desiredMaxSize,
              tags: tagList(tags),
              ...(news.versioning === undefined ? {} : { versioning: VERSIONING[news.versioning] }),
            });
            yield* waitOperation(started, { timeout: "2 minutes" });
            bucket = (yield* getBucket(bucketName)) ?? bucket;
          }

          yield* session.note(bucketName);
          return {
            ...toAttrs(bucket),
            // Object Storage reports a settings change a moment after the
            // operation; return what was applied.
            versioning: news.versioning ?? versioningOf(bucket.versioning),
            defaultStorageClass,
            tags: stripInternalLabels(tags),
          };
        }),

        delete: Effect.fn(function* ({ olds = {}, output, session, force }) {
          // Like an S3 bucket: contents are removed only when the user
          // opted in (`forceDestroy`) or an operator runs `alchemy unsafe
          // nuke` (`force`). Otherwise a non-empty bucket fails to delete.
          const mayEmpty = olds.forceDestroy === true || force === true;
          if (mayEmpty) {
            yield* session.note(`Force destroying bucket ${output.bucketName}`);
            yield* deleteAllObjects(output.bucketName).pipe(
              Effect.catchTag("NoSuchBucket", () => Effect.void),
            );
          }
          const started = yield* storage.deleteBucket({ name: output.bucketName }).pipe(
            Effect.catchTag("NotFound", () => Effect.undefined),
            Effect.retry({
              // Deleted objects can take a moment to stop counting.
              while: (error) => mayEmpty && error._tag === "Conflict",
              schedule: Schedule.exponential("500 millis"),
              times: 6,
            }),
          );
          if (started !== undefined) {
            yield* waitOperation(started, { timeout: "2 minutes" });
          }
        }),
      };
    }),
  );

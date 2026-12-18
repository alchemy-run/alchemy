import * as storage from "@distilled.cloud/gcp/storage_v1";
import { Unowned } from "alchemy/AdoptPolicy";
import { isResolved } from "alchemy/Diff";
import { createPhysicalName } from "alchemy/PhysicalName";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import { tagRecord } from "alchemy/Tags";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as Schedule from "effect/Schedule";
import * as Stream from "effect/Stream";
import { GcpEnvironment } from "../Environment.ts";
import {
  createInternalLabels,
  diffLabels,
  hasAlchemyLabels,
  stripInternalLabels,
  toLabels,
} from "../Labels.ts";
import type { Providers } from "../Providers.ts";

export type BucketProps = {
  /**
   * Globally-unique bucket name. If omitted, a unique name is generated from
   * the stack, stage, and logical id. Must be 3-63 characters, lowercase,
   * and DNS compatible.
   */
  bucketName?: string;
  /**
   * Location of the bucket (`US`, `EU`, `US-CENTRAL1`, …). Immutable —
   * changing it replaces the bucket.
   * @default the stack's GCP region (`GCP.region`, else the profile region, else `us-central1`)
   */
  location?: string;
  /**
   * Default storage class for new objects.
   * @default "STANDARD"
   */
  storageClass?: string;
  /**
   * Whether object versioning is enabled.
   * @default false
   */
  versioning?: boolean;
  /**
   * User labels. Alchemy ownership labels are merged in automatically.
   */
  labels?: Record<string, string>;
  /**
   * Delete all objects (and versions) before destroying the bucket.
   * @default false
   */
  forceDestroy?: boolean;
  /**
   * Enable uniform bucket-level access. Required for managed folders.
   * Hierarchical namespace implies this is enabled. Fine-grained ACLs
   * cannot be used when this is true.
   * @default false
   */
  uniformBucketLevelAccess?: boolean;
  /**
   * Enable hierarchical namespace (first-class folders). Immutable —
   * must be set at create time; changing it replaces the bucket.
   * Implies uniform bucket-level access.
   * @default false
   */
  hierarchicalNamespace?: boolean;
  /**
   * Static website configuration. Cloud Storage applies it when the bucket
   * is served through a CNAME or an external HTTPS load balancer (backend
   * bucket) — not on `storage.googleapis.com/{bucket}/…` path-style URLs.
   * Omitting it removes the configuration.
   */
  website?: BucketWebsite;
  /**
   * Cross-Origin Resource Sharing (CORS) rules, applied in order.
   * Omitting it (or passing `[]`) removes every rule from the bucket.
   * @default []
   */
  cors?: BucketCorsRule[];
  /**
   * Object lifecycle management rules. Pass `[]` to clear every rule; omit
   * to leave existing rules unchanged.
   */
  lifecycle?: BucketLifecycleRule[];
  /**
   * Public access prevention (`"enforced"` blocks all public ACLs and IAM
   * bindings; `"inherited"` defers to organization policy). Omit to leave
   * unchanged.
   */
  publicAccessPrevention?: BucketPublicAccessPrevention;
  /**
   * Soft-delete retention duration in seconds (`0` disables soft delete;
   * GCS accepts `604800`–`7776000` when enabled). Omit to leave unchanged.
   */
  softDeleteRetentionSeconds?: number;
};

export type BucketPublicAccessPrevention = "enforced" | "inherited";

export interface BucketLifecycleAction {
  /** Action type (`Delete`, `SetStorageClass`, `AbortIncompleteMultipartUpload`). */
  type: "Delete" | "SetStorageClass" | "AbortIncompleteMultipartUpload" | (string & {});
  /** Target storage class when `type` is `SetStorageClass`. */
  storageClass?: string;
}

export interface BucketLifecycleCondition {
  /** Age of an object in days. */
  age?: number;
  /** RFC 3339 date (`YYYY-MM-DD`); matches objects created before midnight UTC on this date. */
  createdBefore?: string;
  /** RFC 3339 date (`YYYY-MM-DD`); matches objects whose custom time is before this date. */
  customTimeBefore?: string;
  /** Days elapsed since an object's custom time. */
  daysSinceCustomTime?: number;
  /** Days elapsed since an object became noncurrent (versioned buckets). */
  daysSinceNoncurrentTime?: number;
  /** Matches live (`true`) or noncurrent (`false`) objects. */
  isLive?: boolean;
  /** Regular expression matching object names. */
  matchesPattern?: string;
  /** Object name prefixes to match. */
  matchesPrefix?: string[];
  /** Object name suffixes to match. */
  matchesSuffix?: string[];
  /** Storage classes to match (e.g. `STANDARD`, `NEARLINE`). */
  matchesStorageClass?: string[];
  /** RFC 3339 date (`YYYY-MM-DD`); matches objects that became noncurrent before this date. */
  noncurrentTimeBefore?: string;
  /** Minimum number of newer versions (versioned buckets). */
  numNewerVersions?: number;
  /** Matches objects larger than this size in bytes (decimal string). */
  sizeAboveBytes?: string;
  /** Matches objects smaller than this size in bytes (decimal string). */
  sizeBelowBytes?: string;
}

export interface BucketLifecycleRule {
  /** Action to take when the condition matches. */
  action: BucketLifecycleAction;
  /** Condition(s) under which the action triggers. */
  condition: BucketLifecycleCondition;
}

export interface BucketCorsRule {
  /**
   * Origins allowed to make cross-origin requests, e.g.
   * `["https://example.com"]`. `"*"` means any origin.
   */
  origin?: string[];
  /**
   * HTTP methods that receive CORS response headers, e.g.
   * `["GET", "HEAD", "PUT"]`. `"*"` means any method.
   */
  method?: string[];
  /**
   * Response headers, beyond the simple response headers, the browser may
   * expose to the page, e.g. `["Content-Type", "x-goog-resumable"]`.
   */
  responseHeader?: string[];
  /**
   * Seconds the browser may cache a preflight response
   * (`Access-Control-Max-Age`).
   */
  maxAgeSeconds?: number;
}

export interface BucketWebsite {
  /**
   * Object suffix appended to directory-style requests, e.g. `index.html`
   * so `/docs/` serves `docs/index.html`.
   */
  mainPageSuffix?: string;
  /** Object served (with status 404) when a requested object is missing. */
  notFoundPage?: string;
}

export type Bucket = Resource<
  "GCP.Storage.Bucket",
  BucketProps,
  {
    /** Globally unique bucket name. */
    bucketName: string;
    /** Location of the bucket. */
    location: string;
    /** Location type (`region`, `multi-region`, `dual-region`). */
    locationType: string | undefined;
    /** Default storage class. */
    storageClass: string | undefined;
    /** Whether object versioning is enabled. */
    versioning: boolean;
    /** User labels (Alchemy ownership labels stripped). */
    labels: Record<string, string>;
    /** GCS self-link. */
    selfLink: string | undefined;
    /** Numeric project that owns the bucket. */
    projectNumber: string | undefined;
    /** RFC3339 creation timestamp. */
    timeCreated: string | undefined;
    /** Whether uniform bucket-level access is enabled. */
    uniformBucketLevelAccess: boolean;
    /** Whether hierarchical namespace is enabled. */
    hierarchicalNamespace: boolean;
    /** Static website configuration, if set. */
    website: BucketWebsite | undefined;
    /** Cross-Origin Resource Sharing (CORS) rules, if set. */
    cors: BucketCorsRule[] | undefined;
    /** Object lifecycle management rules, if set. */
    lifecycle: BucketLifecycleRule[] | undefined;
    /** Public access prevention policy (`enforced` or `inherited`). */
    publicAccessPrevention: BucketPublicAccessPrevention;
    /** Soft-delete retention duration in seconds (`0` when disabled). */
    softDeleteRetentionSeconds: number;
  },
  never,
  Providers,
  BucketLookup
>;

/**
 * Props for {@link Bucket.lookup}: find a bucket this stack doesn't manage
 * by its identifiers.
 */
export interface BucketLookup {
  /**
   * Globally-unique bucket name. Must be 3-63 characters, lowercase, and
   * DNS compatible.
   */
  bucketName: string;
}

/**
 * A Google Cloud Storage bucket.
 *
 * ### Creating a Bucket
 * **Example:** Generated name
 * ```typescript
 * const bucket = yield* GCP.Storage.Bucket("assets", {
 *   forceDestroy: true,
 * });
 * ```
 *
 * **Example:** Explicit name, location, and labels
 * ```typescript
 * const bucket = yield* GCP.Storage.Bucket("assets", {
 *   bucketName: "my-app-assets",
 *   location: "US-CENTRAL1",
 *   storageClass: "STANDARD",
 *   versioning: true,
 *   labels: { env: "prod" },
 *   forceDestroy: true,
 * });
 * ```
 *
 * **Example:** Hierarchical namespace (folders)
 * ```typescript
 * const bucket = yield* GCP.Storage.Bucket("tree", {
 *   hierarchicalNamespace: true,
 *   uniformBucketLevelAccess: true,
 *   forceDestroy: true,
 * });
 * ```
 *
 * **Example:** Static website bucket with public read
 * ```typescript
 * const site = yield* GCP.Storage.Bucket("site", {
 *   uniformBucketLevelAccess: true,
 *   website: { mainPageSuffix: "index.html", notFoundPage: "404.html" },
 *   forceDestroy: true,
 * });
 * yield* GCP.IAM.Member("PublicRead", {
 *   kind: "storage.bucket",
 *   name: site.bucketName,
 *   role: "roles/storage.objectViewer",
 *   member: "allUsers",
 * });
 * ```
 *
 * ### Allowing browser uploads with CORS
 * **Example:** Direct uploads from a web app
 * ```typescript
 * const uploads = yield* GCP.Storage.Bucket("uploads", {
 *   uniformBucketLevelAccess: true,
 *   cors: [
 *     {
 *       origin: ["https://app.example.com"],
 *       method: ["HEAD", "GET", "PUT"],
 *       responseHeader: ["Content-Type", "x-goog-resumable"],
 *       maxAgeSeconds: 3600,
 *     },
 *   ],
 * });
 * ```
 *
 * Removing `cors` from the props removes every rule from the bucket,
 * including rules added outside Alchemy.
 *
 * ### Lifecycle rules, public access prevention, and soft delete
 * **Example:** Expire old objects, block public access, and disable soft delete
 * ```typescript
 * const snapshots = yield* GCP.Storage.Bucket("snapshots", {
 *   uniformBucketLevelAccess: true,
 *   publicAccessPrevention: "enforced",
 *   softDeleteRetentionSeconds: 0,
 *   lifecycle: [
 *     { action: { type: "Delete" }, condition: { age: 1 } },
 *   ],
 * });
 * ```
 *
 * **Example:** Expire noncurrent versions on a versioned bucket
 * ```typescript
 * const evidence = yield* GCP.Storage.Bucket("evidence", {
 *   uniformBucketLevelAccess: true,
 *   versioning: true,
 *   publicAccessPrevention: "enforced",
 *   softDeleteRetentionSeconds: 604_800,
 *   lifecycle: [
 *     { action: { type: "Delete" }, condition: { daysSinceNoncurrentTime: 30 } },
 *   ],
 * });
 * ```
 *
 * ### Updating a Bucket
 * **Example:** Change labels
 * ```typescript
 * const bucket = yield* GCP.Storage.Bucket("assets", {
 *   forceDestroy: true,
 *   labels: { env: "prod" },
 * });
 * ```
 *
 * ### Binding from a Function
 * **Example:** PutObject from Cloud Run
 * ```typescript
 * export class Api extends GCP.Function<Api>()(
 *   "Api",
 *   { main: import.meta.url },
 *   Effect.gen(function* () {
 *     const bucket = yield* GCP.Storage.Bucket("assets", { forceDestroy: true });
 *     const putObject = yield* GCP.Storage.PutObject(bucket);
 *     return {
 *       fetch: Effect.gen(function* () {
 *         yield* putObject({ name: "hello.txt", body: "Hello!" }).pipe(
 *           Effect.orDie,
 *         );
 *         return HttpServerResponse.text("ok");
 *       }),
 *     };
 *   }).pipe(Effect.provide([GCP.Storage.PutObjectHttp])),
 * ) {}
 * ```
 *
 * ### Destroying a Bucket
 * **Example:** Empty then delete
 * ```typescript
 * const bucket = yield* GCP.Storage.Bucket("assets", {
 *   forceDestroy: true,
 * });
 * ```
 * `forceDestroy: true` deletes objects before the bucket. `alchemy destroy` waits until the bucket is gone.
 *
 * ### Looking up an existing bucket
 * `Bucket.lookup` references a bucket Alchemy doesn't manage (created in
 * the console or by another stack). It is read during plan/deploy, never
 * created, updated or deleted, and binds like a declared bucket.
 *
 * **Example:** Reference an existing bucket
 * ```typescript
 * const bucket = GCP.Storage.Bucket.lookup({ bucketName: "my-bucket" });
 * ```
 *
 * @resource
 * @category Storage
 */
export const Bucket = Resource<Bucket>("GCP.Storage.Bucket");

export class BucketNotResolved extends Data.TaggedError("GCP.Storage.BucketNotResolved")<{
  bucketName: string;
}> {}

const userLabels = (
  labels: Record<string, string | undefined> | null | undefined,
): Record<string, string> => stripInternalLabels(tagRecord(labels));

const toName = (id: string, name: string | undefined, existing?: string) =>
  Effect.gen(function* () {
    return (
      name ??
      existing ??
      (yield* createPhysicalName({
        id,
        maxLength: 63,
        lowercase: true,
      }))
    );
  });

const toAttrs = (bucket: storage.Bucket) => ({
  bucketName: bucket.name ?? bucket.id ?? "",
  location: bucket.location ?? "",
  locationType: bucket.locationType,
  storageClass: bucket.storageClass,
  versioning: bucket.versioning?.enabled === true,
  labels: userLabels(bucket.labels),
  selfLink: bucket.selfLink,
  projectNumber: bucket.projectNumber,
  timeCreated: bucket.timeCreated,
  uniformBucketLevelAccess: bucket.iamConfiguration?.uniformBucketLevelAccess?.enabled === true,
  hierarchicalNamespace: bucket.hierarchicalNamespace?.enabled === true,
  website: toWebsite(bucket.website),
  cors: toCors(bucket.cors),
  lifecycle: toLifecycle(bucket.lifecycle),
  publicAccessPrevention: toPublicAccessPrevention(bucket.iamConfiguration?.publicAccessPrevention),
  softDeleteRetentionSeconds: toSoftDeleteRetentionSeconds(bucket.softDeletePolicy),
});

const toPublicAccessPrevention = (value: string | undefined): BucketPublicAccessPrevention =>
  value === "enforced" ? "enforced" : "inherited";

const toSoftDeleteRetentionSeconds = (
  policy: storage.BucketSoftDeletePolicy | undefined,
): number => {
  const seconds = Number(policy?.retentionDurationSeconds ?? 0);
  return Number.isFinite(seconds) ? seconds : 0;
};

const normalizeLifecycleRule = (rule: storage.BucketLifecycleRuleItem): BucketLifecycleRule => {
  const action: BucketLifecycleAction = {
    type: rule.action?.type ?? "",
    ...(rule.action?.storageClass !== undefined ? { storageClass: rule.action.storageClass } : {}),
  };
  const c = rule.condition ?? {};
  const condition: BucketLifecycleCondition = {
    ...(c.age !== undefined ? { age: c.age } : {}),
    ...(c.createdBefore !== undefined ? { createdBefore: c.createdBefore } : {}),
    ...(c.customTimeBefore !== undefined ? { customTimeBefore: c.customTimeBefore } : {}),
    ...(c.daysSinceCustomTime !== undefined ? { daysSinceCustomTime: c.daysSinceCustomTime } : {}),
    ...(c.daysSinceNoncurrentTime !== undefined
      ? { daysSinceNoncurrentTime: c.daysSinceNoncurrentTime }
      : {}),
    ...(c.isLive !== undefined ? { isLive: c.isLive } : {}),
    ...(c.matchesPattern !== undefined ? { matchesPattern: c.matchesPattern } : {}),
    ...(c.matchesPrefix !== undefined ? { matchesPrefix: [...c.matchesPrefix] } : {}),
    ...(c.matchesSuffix !== undefined ? { matchesSuffix: [...c.matchesSuffix] } : {}),
    ...(c.matchesStorageClass !== undefined
      ? { matchesStorageClass: [...c.matchesStorageClass] }
      : {}),
    ...(c.noncurrentTimeBefore !== undefined
      ? { noncurrentTimeBefore: c.noncurrentTimeBefore }
      : {}),
    ...(c.numNewerVersions !== undefined ? { numNewerVersions: c.numNewerVersions } : {}),
    ...(c.sizeAboveBytes !== undefined ? { sizeAboveBytes: c.sizeAboveBytes } : {}),
    ...(c.sizeBelowBytes !== undefined ? { sizeBelowBytes: c.sizeBelowBytes } : {}),
  };
  return { action, condition };
};

const toLifecycle = (
  lifecycle: storage.BucketLifecycle | undefined,
): BucketLifecycleRule[] | undefined => {
  const rules = lifecycle?.rule;
  if (rules === undefined || rules.length === 0) return undefined;
  return rules.map(normalizeLifecycleRule);
};

const stableJson = (value: unknown): string =>
  JSON.stringify(value, (_key, current) => {
    if (current && typeof current === "object" && !Array.isArray(current)) {
      return Object.fromEntries(
        Object.entries(current as Record<string, unknown>)
          .filter(([, item]) => item !== undefined)
          .sort(([a], [b]) => a.localeCompare(b)),
      );
    }
    return current;
  });

const lifecycleKey = (rules: readonly storage.BucketLifecycleRuleItem[] | undefined) =>
  stableJson((rules ?? []).map(normalizeLifecycleRule));

const toCors = (cors: storage.BucketCorsItemList | undefined): BucketCorsRule[] | undefined => {
  if (cors === undefined || cors.length === 0) return undefined;
  return cors.map((rule) => ({
    ...(rule.origin !== undefined ? { origin: [...rule.origin] } : {}),
    ...(rule.method !== undefined ? { method: [...rule.method] } : {}),
    ...(rule.responseHeader !== undefined ? { responseHeader: [...rule.responseHeader] } : {}),
    ...(rule.maxAgeSeconds !== undefined ? { maxAgeSeconds: rule.maxAgeSeconds } : {}),
  }));
};

const corsKey = (cors: readonly BucketCorsRule[] | undefined) =>
  JSON.stringify(
    (cors ?? []).map((rule) => ({
      maxAgeSeconds: rule.maxAgeSeconds ?? 0,
      method: rule.method ?? [],
      origin: rule.origin ?? [],
      responseHeader: rule.responseHeader ?? [],
    })),
  );

const toWebsite = (website: storage.BucketWebsite | undefined): BucketWebsite | undefined =>
  website === undefined ||
  (website.mainPageSuffix === undefined && website.notFoundPage === undefined)
    ? undefined
    : {
        mainPageSuffix: website.mainPageSuffix,
        notFoundPage: website.notFoundPage,
      };

const getByName = (bucketName: string) =>
  storage
    .getBuckets({ bucket: bucketName, projection: "full" })
    .pipe(Effect.catchTag("NotFound", () => Effect.undefined));

const emptyBucket = (bucketName: string) =>
  storage.listObjects.items({ bucket: bucketName, versions: true, maxResults: 1000 }).pipe(
    Stream.runCollect,
    Effect.flatMap((chunk) =>
      Effect.forEach(
        chunk,
        (object) =>
          object.name
            ? storage
                .deleteObjects({
                  bucket: bucketName,
                  object: object.name,
                  generation: object.generation,
                })
                .pipe(Effect.catchTag("NotFound", () => Effect.void))
            : Effect.void,
        { concurrency: 8 },
      ),
    ),
    Effect.catchTag("NotFound", () => Effect.void),
  );

const emptyFolders = (bucketName: string) =>
  storage.listFolders.items({ bucket: bucketName, pageSize: 1000 }).pipe(
    Stream.runCollect,
    Effect.flatMap((chunk) => {
      const folders = Array.from(chunk)
        .map((folder) => folder.name)
        .filter((name): name is string => !!name)
        .sort((left, right) => right.length - left.length);
      return Effect.forEach(
        folders,
        (folder) =>
          storage
            .deleteFolders({ bucket: bucketName, folder })
            .pipe(Effect.catchTag("NotFound", () => Effect.void)),
        { concurrency: 1 },
      );
    }),
    Effect.catchTag("NotFound", () => Effect.void),
  );

const emptyManagedFolders = (bucketName: string) =>
  storage.listManagedFolders.items({ bucket: bucketName, pageSize: 1000 }).pipe(
    Stream.runCollect,
    Effect.flatMap((chunk) => {
      const folders = Array.from(chunk)
        .map((folder) => folder.name)
        .filter((name): name is string => !!name)
        .sort((left, right) => right.length - left.length);
      return Effect.forEach(
        folders,
        (managedFolder) =>
          storage
            .deleteManagedFolders({
              bucket: bucketName,
              managedFolder,
              allowNonEmpty: true,
            })
            .pipe(Effect.catchTag("NotFound", () => Effect.void)),
        { concurrency: 1 },
      );
    }),
    Effect.catchTag("NotFound", () => Effect.void),
  );

export const BucketProvider = () =>
  Provider.succeed(Bucket, {
    stables: ["bucketName", "location", "locationType", "projectNumber", "timeCreated", "selfLink"],

    diff: Effect.fn(function* ({ news, olds, output }) {
      if (!isResolved(news)) return undefined;
      // Bucket names are immutable: a new name is a new bucket, and the
      // old one must be deleted rather than left behind.
      const recordedName = output?.bucketName ?? olds?.bucketName;
      if (
        news.bucketName !== undefined &&
        recordedName !== undefined &&
        news.bucketName !== recordedName
      ) {
        return { action: "replace" as const, deleteFirst: false };
      }
      const previous = olds?.location ?? output?.location;
      const next = news.location;
      if (
        previous !== undefined &&
        next !== undefined &&
        previous.toUpperCase() !== next.toUpperCase()
      ) {
        const previousName = olds?.bucketName ?? output?.bucketName;
        const nextName = news.bucketName ?? previousName;
        return {
          action: "replace" as const,
          deleteFirst: nextName !== undefined && nextName === previousName,
        };
      }
      const previousHns = olds?.hierarchicalNamespace ?? output?.hierarchicalNamespace;
      const nextHns = news.hierarchicalNamespace === true;
      if (previousHns !== undefined && previousHns !== nextHns) {
        const previousName = olds?.bucketName ?? output?.bucketName;
        const nextName = news.bucketName ?? previousName;
        return {
          action: "replace" as const,
          deleteFirst: nextName !== undefined && nextName === previousName,
        };
      }
      return undefined;
    }),

    lookup: Effect.fn(function* ({ bucketName }) {
      const existing = yield* getByName(bucketName);
      if (existing === undefined) return undefined;
      return toAttrs(existing);
    }),

    read: Effect.fn(function* ({ id, olds, output }) {
      const bucketName = yield* toName(id, olds?.bucketName, output?.bucketName);
      const existing = yield* getByName(bucketName);
      if (existing === undefined) return undefined;
      const attrs = toAttrs(existing);
      return (yield* hasAlchemyLabels(id, tagRecord(existing.labels))) ? attrs : Unowned(attrs);
    }),

    list: () =>
      Effect.gen(function* () {
        const env = yield* GcpEnvironment.current;
        return yield* storage.listBuckets.items({ project: env.project, projection: "full" }).pipe(
          Stream.filter((bucket) =>
            Object.keys(bucket.labels ?? {}).some((key) => key.startsWith("alchemy-")),
          ),
          Stream.map(toAttrs),
          Stream.runCollect,
          Effect.map((chunk) => Array.from(chunk)),
        );
      }),

    reconcile: Effect.fn(function* ({ id, news, output }) {
      const env = yield* GcpEnvironment.current;
      const bucketName = yield* toName(id, news.bucketName, output?.bucketName);
      const location = news.location ?? output?.location ?? env.region.toUpperCase();
      const storageClass = news.storageClass ?? "STANDARD";
      const versioning = news.versioning === true;
      const hierarchicalNamespace = news.hierarchicalNamespace === true;
      const uniformBucketLevelAccess =
        news.uniformBucketLevelAccess === true || hierarchicalNamespace;
      const configureIam = news.uniformBucketLevelAccess !== undefined || hierarchicalNamespace;
      const desiredLabels = {
        ...toLabels(news.labels),
        ...(yield* createInternalLabels(id)),
      };
      const desiredWebsite = toWebsite(news.website);
      const desiredPap = news.publicAccessPrevention;
      const desiredSoftDelete = news.softDeleteRetentionSeconds;
      const insertIamConfiguration: storage.BucketIamConfiguration | undefined =
        configureIam || desiredPap !== undefined
          ? {
              ...(configureIam
                ? {
                    uniformBucketLevelAccess: {
                      enabled: uniformBucketLevelAccess,
                    },
                  }
                : {}),
              ...(desiredPap !== undefined ? { publicAccessPrevention: desiredPap } : {}),
            }
          : undefined;

      let current = yield* getByName(bucketName);

      if (current === undefined) {
        const created = yield* storage
          .insertBuckets({
            name: bucketName,
            location,
            storageClass,
            versioning: { enabled: versioning },
            labels: desiredLabels,
            hierarchicalNamespace: hierarchicalNamespace ? { enabled: true } : undefined,
            website: desiredWebsite,
            cors: news.cors,
            lifecycle: news.lifecycle !== undefined ? { rule: news.lifecycle } : undefined,
            softDeletePolicy:
              desiredSoftDelete !== undefined
                ? { retentionDurationSeconds: String(desiredSoftDelete) }
                : undefined,
            iamConfiguration: insertIamConfiguration,
            project: env.project,
            projection: "full",
          })
          .pipe(Effect.catchTag("Conflict", () => getByName(bucketName)));
        current = created ?? undefined;
      }

      if (current === undefined) {
        return yield* new BucketNotResolved({ bucketName });
      }

      const observedLabels = tagRecord(current.labels);
      const { upsert, removed } = diffLabels(observedLabels, desiredLabels);
      const labelsChanged = upsert.length > 0 || removed.length > 0;
      const storageClassChanged = (current.storageClass ?? "STANDARD") !== storageClass;
      const versioningChanged = (current.versioning?.enabled === true) !== versioning;
      const ublChanged =
        configureIam &&
        (current.iamConfiguration?.uniformBucketLevelAccess?.enabled === true) !==
          uniformBucketLevelAccess;
      const papChanged =
        desiredPap !== undefined &&
        toPublicAccessPrevention(current.iamConfiguration?.publicAccessPrevention) !== desiredPap;
      const observedWebsite = toWebsite(current.website);
      const websiteChanged =
        observedWebsite?.mainPageSuffix !== desiredWebsite?.mainPageSuffix ||
        observedWebsite?.notFoundPage !== desiredWebsite?.notFoundPage;
      const desiredCors = news.cors ?? [];
      const corsChanged = corsKey(current.cors) !== corsKey(desiredCors);
      const lifecycleChanged =
        news.lifecycle !== undefined &&
        lifecycleKey(current.lifecycle?.rule) !== lifecycleKey(news.lifecycle);
      const softDeleteChanged =
        desiredSoftDelete !== undefined &&
        toSoftDeleteRetentionSeconds(current.softDeletePolicy) !== desiredSoftDelete;

      if (
        labelsChanged ||
        storageClassChanged ||
        versioningChanged ||
        ublChanged ||
        papChanged ||
        websiteChanged ||
        corsChanged ||
        lifecycleChanged ||
        softDeleteChanged
      ) {
        const nextLabels: Record<string, string | null> = { ...desiredLabels };
        for (const key of removed) {
          nextLabels[key] = null;
        }
        const patchIamConfiguration: storage.BucketIamConfiguration | undefined =
          ublChanged || papChanged
            ? {
                ...(ublChanged
                  ? {
                      uniformBucketLevelAccess: {
                        enabled: uniformBucketLevelAccess,
                      },
                    }
                  : {}),
                ...(papChanged ? { publicAccessPrevention: desiredPap } : {}),
              }
            : undefined;
        current = yield* storage
          .patchBuckets({
            storageClass,
            versioning: { enabled: versioning },
            labels: nextLabels as unknown as Record<string, string>,
            iamConfiguration: patchIamConfiguration,
            website: websiteChanged
              ? ((desiredWebsite === undefined
                  ? null
                  : {
                      mainPageSuffix: desiredWebsite.mainPageSuffix ?? null,
                      notFoundPage: desiredWebsite.notFoundPage ?? null,
                    }) as unknown as storage.BucketWebsite)
              : undefined,
            cors: corsChanged ? desiredCors : undefined,
            lifecycle: lifecycleChanged ? { rule: news.lifecycle ?? [] } : undefined,
            softDeletePolicy: softDeleteChanged
              ? { retentionDurationSeconds: String(desiredSoftDelete) }
              : undefined,
            bucket: bucketName,
            projection: "full",
          })
          .pipe(
            Effect.retry({
              while: (error) => error._tag === "Conflict",
              times: 5,
              schedule: Schedule.exponential("1 second"),
            }),
          );
      }

      return toAttrs(current);
    }),

    delete: Effect.fn(function* ({ olds, output, force }) {
      const mayEmpty = olds.forceDestroy === true || force === true;
      const empty = Effect.gen(function* () {
        yield* emptyBucket(output.bucketName);
        if (output.hierarchicalNamespace) {
          yield* emptyFolders(output.bucketName);
        }
        if (output.uniformBucketLevelAccess) {
          yield* emptyManagedFolders(output.bucketName);
        }
      });
      // A writer that is still running (e.g. a Dataflow job staging temp
      // files) can add objects between the empty and the delete, which fails
      // with 409 "not empty"; with forceDestroy, empty again and retry.
      yield* Effect.gen(function* () {
        if (mayEmpty) yield* empty;
        yield* storage
          .deleteBuckets({ bucket: output.bucketName })
          .pipe(Effect.catchTag("NotFound", () => Effect.void));
      }).pipe(
        Effect.retry({
          while: (error) => mayEmpty && error._tag === "Conflict",
          times: 6,
          schedule: Schedule.spaced("10 seconds"),
        }),
      );
    }),
  });

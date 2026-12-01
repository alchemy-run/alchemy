import * as S3 from "@distilled.cloud/s3";
import * as AwsCompatible from "@distilled.cloud/yandex-cloud/AwsCompatible";
import type { Credentials } from "@distilled.cloud/yandex-cloud/Credentials";
import * as storage from "@distilled.cloud/yandex-cloud/storage_bucket";
import { CredentialsStoreLive } from "alchemy/Auth/Credentials";
import { type BucketObjects, makeBucketState } from "alchemy/State/BucketState";
import * as Provisioning from "alchemy/State/Provisioning";
import { State, StateStoreError } from "alchemy/State/State";
import { recordStateStoreInit } from "alchemy/Telemetry/Metrics";
import { globalLogs } from "alchemy/Util/LogRecord";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import type { HttpClient } from "effect/http/HttpClient";
import * as Layer from "effect/Layer";
import * as Schedule from "effect/Schedule";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import { YandexCloudAuth } from "../AuthProvider.ts";
import * as YandexCloudCredentials from "../Credentials.ts";
import * as Environment from "../Environment.ts";
import { YandexCloudEnvironment } from "../Environment.ts";
import { waitOperation } from "../Operation.ts";

export interface ObjectStorageStateOptions {
  /**
   * A store other than the folder's default, by logical name: its bucket is
   * `alchemy-state-<name>-<folderId>`. The bucket is created on first use,
   * except in CI, where `alchemy state bootstrap --backend yandex-cloud --name <name>`
   * provisions it ahead.
   *
   * @default the folder's default store, `alchemy-state-<folderId>`
   */
  name?: string;
  /**
   * A full bucket name instead of one derived from
   * {@link ObjectStorageStateOptions.name}, e.g. an existing bucket. Created
   * in the profile's folder on first use if it does not exist.
   */
  bucketName?: string;
  /**
   * Key prefix within the bucket under which all state objects are stored,
   * e.g. `"alchemy"`. A trailing `/` is appended automatically.
   *
   * @default "" (bucket root)
   */
  prefix?: string;
}

/** Context required by the distilled Object Storage operations. */
type StorageDeps = Credentials | HttpClient;

const DELETE_BATCH_SIZE = 1000;

/**
 * Build the default state bucket name, `alchemy-state-[<name>-]<folderId>`.
 * Bucket names are global; folder ids are unique, so the name is
 * deterministic per folder and fits Object Storage's 63 characters.
 */
export const createStateBucketName = (folderId: string, name?: string) =>
  `alchemy-state-${name === undefined ? "" : `${name}-`}${folderId}`.toLowerCase();

/** A state bucket, or `undefined` when there is none. */
const observeBucket = (name: string) =>
  storage
    .getBucket({ name })
    // Only a typed not-found means "no bucket": a 403 must not read as absent.
    .pipe(Effect.catchTag("NotFound", () => Effect.undefined));

/** Whether a state bucket exists. */
export const stateBucketExists = (bucket: string) =>
  observeBucket(bucket).pipe(Effect.map((observed) => observed !== undefined));

/**
 * State store backed by a Yandex Object Storage bucket.
 *
 * Stack state is persisted as JSON objects in a bucket in your folder,
 * laid out like the local state store's file tree:
 *
 * ```
 * s3://{bucket}/{prefix}{stack}/{stage}/{fqn}.json
 * s3://{bucket}/{prefix}{stack}/{stage}/__stack_output__.json
 * s3://{bucket}/{prefix}{stack}/{stage}/__lease__.json
 * ```
 *
 * Concurrent deploys of one stack and stage share an `__lease__.json`
 * object written with conditional puts (`If-None-Match` / `If-Match` on
 * the ETag). The second deploy fails immediately instead of mixing rows.
 *
 * Objects go through Object Storage's S3 API, authenticated with the
 * profile's IAM token (no static access key). The bucket is created on the
 * first state operation if it does not exist, private and with object
 * versioning, so an overwritten state object can be recovered. Anyone with
 * `storage.editor` on the folder can use the store.
 *
 * ### Using the Object Storage State Store
 * Pass `YandexCloud.state()` as the `state` option of a Stack. By default
 * the state is stored in a bucket named `alchemy-state-{folderId}`.
 *
 * **Example:** Default bucket
 * ```typescript
 * import * as Alchemy from "alchemy";
 * import * as YandexCloud from "@alchemy.run/yandex-cloud";
 * import * as Effect from "effect/Effect";
 *
 * export default Alchemy.Stack(
 *   "MyApp",
 *   { providers: YandexCloud.providers(), state: YandexCloud.state() },
 *   Effect.gen(function* () {
 *     return {};
 *   }),
 * );
 * ```
 *
 * **Example:** Named store with a key prefix
 * ```typescript
 * export default Alchemy.Stack(
 *   "MyApp",
 *   {
 *     providers: YandexCloud.providers(),
 *     state: YandexCloud.state({ name: "platform", prefix: "alchemy" }),
 *   },
 *   Effect.gen(function* () {
 *     return {};
 *   }),
 * );
 * ```
 *
 * ### Provisioning in CI
 * In CI (`CI=true`) a missing bucket fails the run instead of being
 * created. Create it once ahead of time:
 *
 * **Example:** Bootstrap the bucket
 * ```sh
 * alchemy state bootstrap --backend yandex-cloud --profile <your-ci-profile>
 * ```
 *
 * @resource
 */
export const state = (options: ObjectStorageStateOptions = {}) =>
  Layer.effect(
    State,
    Effect.gen(function* () {
      const scope = yield* Effect.scope;
      const context = yield* Effect.context<
        StorageDeps | YandexCloudEnvironment | SecureRandom.SecureRandom
      >();

      // Bind the lease to this layer's scope. The cached effect runs on the
      // first state operation, which may sit in a shorter scope.
      const make = Scope.provide(makeObjectStorageState(options), scope).pipe(
        recordStateStoreInit,
        // Folder-level: filed in the global run log, not the project's.
        globalLogs,
        Effect.orDie,
        Effect.provideContext(context),
      );

      return yield* Effect.cached(make);
    }),
  ).pipe(Layer.provideMerge(stateEnvironment()), Layer.orDie);

/**
 * Construct an Object Storage-backed `StateService`. Resolving the folder
 * and ensuring the bucket run on the first state operation.
 */
export const makeObjectStorageState = (options: ObjectStorageStateOptions = {}) =>
  Effect.gen(function* () {
    const context = yield* Effect.context<
      StorageDeps | YandexCloudEnvironment | SecureRandom.SecureRandom
    >();

    const toError = (cause: unknown) =>
      cause instanceof StateStoreError
        ? cause
        : new StateStoreError({
            message:
              cause instanceof Error
                ? cause.message
                : typeof cause === "object" && cause !== null && "_tag" in cause
                  ? `Object Storage state store error: ${String(cause._tag)}`
                  : `Object Storage state store error: ${String(cause)}`,
            cause: cause instanceof Error ? cause : undefined,
          });

    // S3 calls run under the bearer-token layer, built once from the
    // profile's Yandex Cloud credentials.
    const s3Context = yield* Layer.build(AwsCompatible.layerS3()).pipe(
      Effect.provideContext(context),
      Effect.mapError(toError),
    );

    const run = <A, E>(
      effect: Effect.Effect<A, E, S3Deps | HttpClient>,
    ): Effect.Effect<A, StateStoreError> =>
      effect.pipe(
        Effect.provideContext(s3Context),
        Effect.provideContext(context),
        Effect.mapError(toError),
      );

    const objects = Effect.gen(function* () {
      const { folderId } = yield* YandexCloudEnvironment.current;
      if (options.name !== undefined) yield* Provisioning.storeName(options.name);
      const bucketName = options.bucketName ?? createStateBucketName(folderId, options.name);
      const ensure = ensureStateBucket(
        bucketName,
        folderId,
        // Only guard the engine-derived name against global-namespace
        // squatting; an explicit bucketName is the user's own choice.
        options.bucketName === undefined,
      );
      yield* (yield* stateBucketExists(bucketName))
        ? ensure
        : Provisioning.deployMissing(
            {
              backend: "yandex-cloud",
              flags: { name: options.name },
              label: `Object Storage state bucket '${bucketName}'`,
              configured: options.bucketName !== undefined,
            },
            ensure,
          );
      return objectStorageObjects(bucketName, run);
    }).pipe(Effect.provideContext(context), Effect.mapError(toError));

    return yield* makeBucketState({
      id: "yandex-object-storage",
      label: "Object Storage",
      prefix: options.prefix,
      objects,
    });
  });

type S3Deps = Layer.Success<ReturnType<typeof AwsCompatible.layerS3>>;

/**
 * Object Storage serves a JSON object compressed and calls its ETag weak
 * (`W/"…"`), while `If-Match` compares strongly, so a conditional write or
 * delete at a weak ETag never holds. The hash is the object's own, so the
 * strong form names the same version.
 */
const strongETag = (etag: string | undefined) => (etag ?? "").replace(/^W\//, "");

/** The Object Storage {@link BucketObjects} of `bucket`, versioned by ETag. */
const objectStorageObjects = (
  bucket: string,
  run: <A, E>(
    effect: Effect.Effect<A, E, S3Deps | HttpClient>,
  ) => Effect.Effect<A, StateStoreError>,
): BucketObjects => ({
  listKeys: (prefix) =>
    run(
      S3.listObjectsV2.pages({ Bucket: bucket, Prefix: prefix }).pipe(
        Stream.flatMap((page) => Stream.fromIterable(page.Contents ?? [])),
        Stream.map((object) => object.Key),
        Stream.filter((key): key is string => key !== undefined),
        Stream.runCollect,
        Effect.map((keys) => Array.from(keys)),
      ),
    ),
  listChildren: (prefix) =>
    run(
      S3.listObjectsV2.pages({ Bucket: bucket, Prefix: prefix, Delimiter: "/" }).pipe(
        Stream.flatMap((page) => Stream.fromIterable(page.CommonPrefixes ?? [])),
        // `{prefix}{name}/` -> `{name}`
        Stream.map((common) => common.Prefix),
        Stream.filter((p): p is string => p !== undefined),
        Stream.map((p) => p.slice(prefix.length, -1)),
        Stream.runCollect,
        Effect.map((names) => Array.from(names)),
      ),
    ),
  read: (key) =>
    run(
      S3.getObject({ Bucket: bucket, Key: key }).pipe(
        Effect.flatMap((result) =>
          result.Body === undefined
            ? Effect.undefined
            : result.Body.pipe(
                Stream.decodeText,
                Stream.mkString,
                Effect.map((text) => ({ text, version: strongETag(result.ETag) })),
              ),
        ),
        Effect.catchTag("NoSuchKey", () => Effect.undefined),
      ),
    ),
  write: (key, body, condition) =>
    run(
      S3.putObject({
        Bucket: bucket,
        Key: key,
        Body: body,
        ContentType: "application/json",
        ...(condition === undefined
          ? {}
          : "ifAbsent" in condition
            ? { IfNoneMatch: "*" }
            : { IfMatch: condition.ifVersion }),
      }).pipe(
        Effect.flatMap((result) =>
          result.ETag === undefined
            ? Effect.fail(
                new StateStoreError({
                  message: `Object Storage state object '${key}' was written without an ETag`,
                }),
              )
            : Effect.succeed<string | undefined>(result.ETag),
        ),
        Effect.retry({
          while: (error) => error._tag === "ConditionalRequestConflict",
          schedule: Schedule.spaced("200 millis"),
          times: 4,
        }),
        // A lost condition: 412, or 409 after retries.
        Effect.catchTag(
          ["PreconditionFailed", "ConditionalRequestConflict"],
          () => Effect.undefined,
        ),
      ),
    ),
  delete: (key, ifVersion) =>
    run(
      S3.deleteObject({
        Bucket: bucket,
        Key: key,
        ...(ifVersion === undefined ? {} : { IfMatch: ifVersion }),
      }).pipe(
        Effect.asVoid,
        // Deleting at another version succeeds without deleting.
        Effect.catchTag("PreconditionFailed", () => Effect.void),
      ),
    ),
  deleteMany: (keys) =>
    run(
      Effect.forEach(
        Array.from({ length: Math.ceil(keys.length / DELETE_BATCH_SIZE) }, (_, i) =>
          keys.slice(i * DELETE_BATCH_SIZE, (i + 1) * DELETE_BATCH_SIZE),
        ),
        (batch) =>
          S3.deleteObjects({
            Bucket: bucket,
            Delete: { Objects: batch.map((Key) => ({ Key })), Quiet: true },
          }),
        { discard: true },
      ),
    ),
});

/**
 * Observe-then-ensure the state bucket: create it in the folder if missing
 * (tolerating create races), refuse a bucket of another folder, and
 * converge versioning and private access.
 */
const ensureStateBucket = (bucket: string, folderId: string, enforceOwnership: boolean) =>
  Effect.gen(function* () {
    const observed = yield* observeBucket(bucket);
    if (observed === undefined) {
      yield* Effect.logInfo(`Object Storage state store: creating bucket ${bucket}`);
      const started = yield* storage.createBucket({
        name: bucket,
        folderId,
        versioning: "VERSIONING_ENABLED",
        anonymousAccessFlags: { read: false, list: false, configRead: false },
      });
      yield* waitOperation(started, { timeout: "2 minutes" });
      return;
    }
    // Bucket names are a global namespace: another folder (or another
    // cloud's account) may own `alchemy-state-<ours>`. Fail closed.
    if (enforceOwnership && observed.folderId !== folderId) {
      return yield* new StateStoreError({
        message:
          `Refusing to use Object Storage bucket "${bucket}": it belongs to folder ${observed.folderId}, ` +
          `not ${folderId}. Bucket names are a global namespace. Use a different state bucket name, ` +
          `or remove the foreign bucket.`,
      });
    }
    if (observed.versioning !== "VERSIONING_ENABLED") {
      const started = yield* storage.updateBucket({
        name: bucket,
        updateMask: "versioning",
        versioning: "VERSIONING_ENABLED",
      });
      yield* waitOperation(started, { timeout: "1 minute" });
    }
  }).pipe(
    Effect.retry({
      // A lost create race: re-observe, then the bucket is checked like any
      // existing one.
      while: (error) => error._tag === "Conflict",
      schedule: Schedule.spaced("2 seconds"),
      times: 5,
    }),
  );

/** The profile's Yandex Cloud environment, resolved the way {@link state} resolves it. */
export const stateEnvironment = () =>
  // Fresh per call, so an environment provided to this layer is not
  // shadowed by one memoized for another stack in the same run.
  Layer.fresh(Environment.fromAuthProvider()).pipe(
    Layer.provideMerge(Layer.fresh(YandexCloudCredentials.fromAuthProvider())),
    Layer.provideMerge(YandexCloudAuth),
    Layer.provideMerge(CredentialsStoreLive),
  );

/**
 * Create the state bucket with its defaults, or converge an existing one to
 * them: what first use of {@link state} does.
 */
export const provisionStateBucket = (
  bucket: string,
  folderId: string,
): Effect.Effect<void, StateStoreError, StorageDeps> =>
  ensureStateBucket(bucket, folderId, true).pipe(
    Effect.mapError((cause) =>
      cause._tag === "StateStoreError"
        ? cause
        : new StateStoreError({
            message: `Could not provision state bucket ${bucket}: ${cause._tag}`,
          }),
    ),
  );

import { createHash } from "node:crypto";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as YandexCloud from "@alchemy.run/yandex-cloud";
import { makeObjectStorageState } from "@alchemy.run/yandex-cloud";
import { createStateBucketName } from "@alchemy.run/yandex-cloud/StateStore/State";
import * as S3 from "@distilled.cloud/s3";
import * as AwsCompatible from "@distilled.cloud/yandex-cloud/AwsCompatible";
import * as storage from "@distilled.cloud/yandex-cloud/storage_bucket";
import { StateStoreError, type ResourceState, type StateService } from "alchemy/State";
import * as Effect from "effect/Effect";
import * as Schedule from "effect/Schedule";

const { test } = Test.make({ providers: YandexCloud.providers() });

const STACK = "ObjectStorageStateStoreTestStack";

const tags = [
  "provider:yandex-cloud",
  "provider:yandex-cloud:storage",
  "provider:yandex-cloud:statestore",
  "live",
];

const resource = (fqn: string, attr: Record<string, unknown>): ResourceState =>
  ({
    resourceType: "test:resource",
    namespace: undefined,
    fqn,
    logicalId: fqn,
    instanceId: `instance-${fqn}`,
    providerVersion: 1,
    status: "created",
    downstream: [],
    bindings: [],
    props: {},
    attr,
  }) as ResourceState;

/** A store name unique to this test and stage, so runs never share a bucket. */
const storeName = (stage: string, test: string) =>
  `it-${createHash("sha256").update(`${stage}/${test}`).digest("hex").slice(0, 10)}`;

const bucketOf = (name: string) =>
  Effect.map(YandexCloud.YandexCloudEnvironment.current, ({ folderId }) =>
    createStateBucketName(folderId, name),
  );

/** Delete every object version, then the bucket. Missing is fine. */
const deleteBucket = (bucket: string) =>
  Effect.gen(function* () {
    const exists = yield* storage.getBucket({ name: bucket }).pipe(
      Effect.as(true),
      Effect.catchTag("NotFound", () => Effect.succeed(false)),
    );
    if (!exists) return;
    let keyMarker: string | undefined;
    let versionIdMarker: string | undefined;
    while (true) {
      const page = yield* S3.listObjectVersions({
        Bucket: bucket,
        KeyMarker: keyMarker,
        VersionIdMarker: versionIdMarker,
      }).pipe(Effect.provide(AwsCompatible.layerS3()));
      yield* Effect.forEach(
        [...(page.Versions ?? []), ...(page.DeleteMarkers ?? [])],
        (version) =>
          S3.deleteObject({ Bucket: bucket, Key: version.Key!, VersionId: version.VersionId }).pipe(
            Effect.provide(AwsCompatible.layerS3()),
          ),
        { discard: true },
      );
      if (!page.IsTruncated) break;
      keyMarker = page.NextKeyMarker;
      versionIdMarker = page.NextVersionIdMarker;
    }
    const op = yield* storage.deleteBucket({ name: bucket }).pipe(
      Effect.retry({
        while: (error) => error._tag === "Conflict",
        schedule: Schedule.spaced("1 second"),
        times: 8,
      }),
    );
    yield* YandexCloud.waitOperation(op, { timeout: "2 minutes" });
  });

const bucketGone = (bucket: string) =>
  storage.getBucket({ name: bucket }).pipe(
    Effect.as(false),
    Effect.catchTag("NotFound", () => Effect.succeed(true)),
  );

test.provider(
  "first use creates a private, versioned state bucket in the folder",
  (stack) =>
    Effect.gen(function* () {
      const { folderId } = yield* YandexCloud.YandexCloudEnvironment.current;
      const name = storeName(stack.stage, "first-use");
      const bucket = yield* bucketOf(name);
      yield* deleteBucket(bucket);

      yield* Effect.gen(function* () {
        const state = yield* makeObjectStorageState({ name });
        expect(yield* state.listStacks()).toEqual([]);

        const created = yield* storage.getBucket({ name: bucket });
        expect(created.folderId).toBe(folderId);
        expect(created.versioning).toBe("VERSIONING_ENABLED");
        expect(created.anonymousAccessFlags?.read ?? false).toBe(false);
        expect(created.anonymousAccessFlags?.list ?? false).toBe(false);

        // Drift is converged on the next first use.
        const op = yield* storage.updateBucket({
          name: bucket,
          updateMask: "versioning",
          versioning: "VERSIONING_SUSPENDED",
        });
        yield* YandexCloud.waitOperation(op);
        // Object Storage reports the change a moment after the operation.
        yield* storage.getBucket({ name: bucket }).pipe(
          Effect.repeat({
            schedule: Schedule.spaced("3 seconds"),
            until: (observed) => observed.versioning === "VERSIONING_SUSPENDED",
            times: 10,
          }),
        );
        const again = yield* makeObjectStorageState({ name });
        expect(yield* again.listStacks()).toEqual([]);
        const converged = yield* storage.getBucket({ name: bucket }).pipe(
          Effect.repeat({
            schedule: Schedule.spaced("3 seconds"),
            until: (observed) => observed.versioning === "VERSIONING_ENABLED",
            times: 10,
          }),
        );
        expect(converged.versioning).toBe("VERSIONING_ENABLED");
      }).pipe(Effect.ensuring(deleteBucket(bucket).pipe(Effect.orDie)));

      expect(yield* bucketGone(bucket)).toBe(true);
    }),
  { tags, timeout: 180_000 },
);

test.provider(
  "set/get/list/delete round-trips state through Object Storage",
  (stack) =>
    Effect.gen(function* () {
      const name = storeName(stack.stage, "round-trip");
      const bucket = yield* bucketOf(name);
      yield* deleteBucket(bucket);

      yield* Effect.scoped(
        Effect.gen(function* () {
          const state = yield* makeObjectStorageState({ name, prefix: "test-state" });
          const stage = "round-trip";
          const a = resource("Parent/ResourceA", { value: "a" });
          const b = resource("ResourceB", { value: "b" });

          yield* state.set({ stack: STACK, stage, fqn: a.fqn, value: a });
          yield* state.set({ stack: STACK, stage, fqn: b.fqn, value: b });

          expect(yield* state.get({ stack: STACK, stage, fqn: a.fqn })).toEqual(a);
          expect(yield* state.get({ stack: STACK, stage, fqn: "does-not-exist" })).toBeUndefined();

          const fqns = yield* state.list({ stack: STACK, stage });
          expect([...fqns].sort()).toEqual(["Parent/ResourceA", "ResourceB"]);
          expect(yield* state.listStacks()).toContain(STACK);
          expect(yield* state.listStages(STACK)).toContain(stage);

          yield* state.delete({ stack: STACK, stage, fqn: a.fqn });
          expect(yield* state.get({ stack: STACK, stage, fqn: a.fqn })).toBeUndefined();
          // deleting a missing resource is a no-op
          yield* state.delete({ stack: STACK, stage, fqn: a.fqn });

          yield* state.setOutput({ stack: STACK, stage, value: { url: "https://example.com" } });
          expect(yield* state.getOutput({ stack: STACK, stage })).toEqual({
            url: "https://example.com",
          });
          // the output bookkeeping object must not leak into list()
          expect(yield* state.list({ stack: STACK, stage })).toEqual(["ResourceB"]);

          yield* state.deleteStack({ stack: STACK, stage });
          expect(yield* state.list({ stack: STACK, stage })).toEqual([]);
          expect(yield* state.getOutput({ stack: STACK, stage })).toBeUndefined();
        }),
      ).pipe(Effect.ensuring(deleteBucket(bucket).pipe(Effect.orDie)));

      expect(yield* bucketGone(bucket)).toBe(true);
    }),
  { tags, timeout: 180_000 },
);

test.provider(
  "a second Object Storage state store cannot write a stage another deploy holds",
  (stack) =>
    Effect.gen(function* () {
      const name = storeName(stack.stage, "lease");
      const bucket = yield* bucketOf(name);
      yield* deleteBucket(bucket);
      const options = { name, prefix: "lease" };
      const stage = "race";
      const created = resource("Vpc", { vpcId: "vpc-aaaa" });
      const request = { stack: STACK, stage, fqn: created.fqn, value: created };

      yield* Effect.gen(function* () {
        yield* Effect.scoped(
          Effect.gen(function* () {
            const held = yield* makeObjectStorageState(options);
            yield* held.set(request);
            const other = yield* makeObjectStorageState(options);
            const error = yield* other
              .set({ ...request, value: { ...created, attr: { vpcId: "vpc-bbbb" } } })
              .pipe(Effect.flip);
            expect(error).toBeInstanceOf(StateStoreError);
            expect(error.message).toContain("another deploy holds the Object Storage state lock");
            expect(yield* held.get({ stack: STACK, stage, fqn: created.fqn })).toMatchObject({
              attr: { vpcId: "vpc-aaaa" },
            });
            // The lease object is not a resource row.
            expect(yield* held.list({ stack: STACK, stage })).toEqual([created.fqn]);
          }),
        );

        // The first store's scope has closed and released the lease.
        yield* Effect.scoped(
          Effect.gen(function* () {
            const next: StateService = yield* makeObjectStorageState(options);
            yield* next.set({ ...request, value: { ...created, attr: { vpcId: "vpc-cccc" } } });
            expect(yield* next.get({ stack: STACK, stage, fqn: created.fqn })).toMatchObject({
              attr: { vpcId: "vpc-cccc" },
            });
            yield* next.deleteStack({ stack: STACK, stage });
          }),
        );
      }).pipe(Effect.ensuring(deleteBucket(bucket).pipe(Effect.orDie)));

      expect(yield* bucketGone(bucket)).toBe(true);
    }),
  { tags, timeout: 180_000 },
);

test.provider(
  "Object Storage honours the conditional writes the state lease relies on",
  (stack) =>
    Effect.gen(function* () {
      const name = storeName(stack.stage, "conditions");
      const bucket = yield* bucketOf(name);
      yield* deleteBucket(bucket);
      const s3 = Effect.provide(AwsCompatible.layerS3());
      const outcome = <A, E extends { readonly _tag: string }, R>(effect: Effect.Effect<A, E, R>) =>
        effect.pipe(
          Effect.map(() => "ok" as const),
          Effect.catch((error) => Effect.succeed(error._tag)),
        );

      yield* Effect.gen(function* () {
        // First use creates the bucket.
        yield* (yield* makeObjectStorageState({ name })).listStacks();
        const Key = "lease.json";
        const first = yield* S3.putObject({
          Bucket: bucket,
          Key,
          Body: "a",
          IfNoneMatch: "*",
        }).pipe(s3);
        expect(first.ETag).toBeDefined();
        const results = {
          createExisting: yield* outcome(
            S3.putObject({ Bucket: bucket, Key, Body: "b", IfNoneMatch: "*" }).pipe(s3),
          ),
          overwriteCurrent: yield* outcome(
            S3.putObject({ Bucket: bucket, Key, Body: "c", IfMatch: first.ETag }).pipe(s3),
          ),
          overwriteStale: yield* outcome(
            S3.putObject({ Bucket: bucket, Key, Body: "d", IfMatch: first.ETag }).pipe(s3),
          ),
          deleteStale: yield* outcome(
            S3.deleteObject({ Bucket: bucket, Key, IfMatch: first.ETag }).pipe(s3),
          ),
        };
        const after = yield* S3.getObject({ Bucket: bucket, Key }).pipe(s3);
        const current = after.ETag;
        const deleteCurrent = yield* outcome(
          S3.deleteObject({ Bucket: bucket, Key, IfMatch: current }).pipe(s3),
        );
        const gone = yield* outcome(S3.getObject({ Bucket: bucket, Key }).pipe(s3));
        expect(results).toEqual({
          createExisting: "PreconditionFailed",
          overwriteCurrent: "ok",
          overwriteStale: "PreconditionFailed",
          // A delete at another version is refused, and the store treats
          // that as "nothing to delete".
          deleteStale: "PreconditionFailed",
        });
        expect(deleteCurrent).toBe("ok");
        expect(gone).toBe("NoSuchKey");
      }).pipe(Effect.ensuring(deleteBucket(bucket).pipe(Effect.orDie)));
    }),
  { tags, timeout: 180_000 },
);

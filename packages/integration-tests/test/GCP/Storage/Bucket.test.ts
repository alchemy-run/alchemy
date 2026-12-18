import * as GCP from "@alchemy.run/gcp";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as storage from "@distilled.cloud/gcp/storage_v1";
import * as Effect from "effect/Effect";
import { MinimumLogLevel } from "effect/References";
import * as Schedule from "effect/Schedule";

const { test } = Test.make({ providers: GCP.providers() });

const logLevel = Effect.provideService(MinimumLogLevel, process.env.DEBUG ? "Debug" : "Info");

const waitUntilGone = (bucketName: string) =>
  storage.getBuckets({ bucket: bucketName }).pipe(
    Effect.as("found" as const),
    Effect.catchTag("NotFound", () => Effect.succeed("gone" as const)),
    Effect.repeat({
      schedule: Schedule.spaced("1 second"),
      until: (status) => status === "gone",
      times: 10,
    }),
  );

test.provider(
  "create, update, and delete a bucket",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const created = yield* stack.deploy(
        Effect.gen(function* () {
          return yield* GCP.Storage.Bucket("Assets", {
            location: "US-CENTRAL1",
            labels: { env: "test" },
            forceDestroy: true,
          });
        }),
      );

      expect(created.bucketName).toEqual(expect.any(String));
      expect(created.location.toUpperCase()).toEqual("US-CENTRAL1");
      expect(created.labels).toMatchObject({ env: "test" });
      expect(created.versioning).toEqual(false);

      const fetched = yield* storage.getBuckets({
        bucket: created.bucketName,
        projection: "full",
      });
      expect(fetched.name).toEqual(created.bucketName);
      expect(fetched.labels?.env).toEqual("test");

      const updated = yield* stack.deploy(
        Effect.gen(function* () {
          return yield* GCP.Storage.Bucket("Assets", {
            bucketName: created.bucketName,
            location: "US-CENTRAL1",
            storageClass: "NEARLINE",
            versioning: true,
            labels: { env: "prod", role: "assets" },
            forceDestroy: true,
          });
        }),
      );

      expect(updated.bucketName).toEqual(created.bucketName);
      expect(updated.versioning).toEqual(true);
      expect(updated.storageClass).toEqual("NEARLINE");
      expect(updated.labels).toMatchObject({ env: "prod", role: "assets" });

      const trimmed = yield* stack.deploy(
        Effect.gen(function* () {
          return yield* GCP.Storage.Bucket("Assets", {
            bucketName: created.bucketName,
            location: "US-CENTRAL1",
            storageClass: "NEARLINE",
            versioning: true,
            labels: { env: "prod" },
            forceDestroy: true,
          });
        }),
      );

      expect(trimmed.labels).toMatchObject({ env: "prod" });
      expect(trimmed.labels.role).toBeUndefined();
      const fetchedTrimmed = yield* storage.getBuckets({
        bucket: trimmed.bucketName,
        projection: "full",
      });
      expect(fetchedTrimmed.labels?.role).toBeUndefined();

      yield* stack.destroy();

      const gone = yield* waitUntilGone(created.bucketName);
      expect(gone).toEqual("gone");
    }).pipe(logLevel),
  { tags: ["provider:gcp", "provider:gcp:storage", "live"], timeout: 120_000 },
);

test.provider(
  "converges bucket CORS rules, including rules added outside Alchemy",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const uploads = (cors?: GCP.Storage.BucketCorsRule[]) =>
        GCP.Storage.Bucket("Uploads", {
          location: "US-CENTRAL1",
          forceDestroy: true,
          ...(cors !== undefined ? { cors } : {}),
        });
      const observedCors = (bucketName: string) =>
        storage
          .getBuckets({ bucket: bucketName, projection: "full" })
          .pipe(Effect.map((bucket) => bucket.cors ?? []));

      const first = {
        origin: ["https://example.com"],
        method: ["GET", "HEAD", "PUT"],
        responseHeader: ["Content-Type"],
        maxAgeSeconds: 3600,
      };
      const second = [
        {
          origin: ["https://app.example.com"],
          method: ["GET"],
          maxAgeSeconds: 60,
        },
        {
          origin: ["*"],
          method: ["HEAD"],
          responseHeader: ["Content-Length", "x-goog-resumable"],
        },
      ];

      const created = yield* stack.deploy(uploads([first]));
      expect(created.cors).toEqual([first]);
      expect(yield* observedCors(created.bucketName)).toEqual([first]);

      // Unchanged rules plan no update.
      expect((yield* stack.plan(uploads([first]))).resources.Uploads).toMatchObject({
        action: "noop",
      });

      const updated = yield* stack.deploy(uploads(second));
      expect(updated.bucketName).toEqual(created.bucketName);
      expect(updated.cors).toEqual(second);
      expect(yield* observedCors(created.bucketName)).toEqual(second);

      // Omitting `cors` removes every rule.
      const omitted = yield* stack.deploy(uploads());
      expect(omitted.cors).toBeUndefined();
      expect(yield* observedCors(created.bucketName)).toEqual([]);

      // Rules added outside Alchemy are removed on the next deploy.
      yield* storage.patchBuckets({ bucket: created.bucketName, cors: [first] });
      expect(yield* observedCors(created.bucketName)).toEqual([first]);
      const reverted = yield* stack.deploy(uploads([]));
      expect(reverted.cors).toBeUndefined();
      expect(yield* observedCors(created.bucketName)).toEqual([]);

      yield* stack.destroy();
      const gone = yield* waitUntilGone(created.bucketName);
      expect(gone).toEqual("gone");
    }).pipe(logLevel),
  { tags: ["provider:gcp", "provider:gcp:storage", "live"], timeout: 180_000 },
);

test.provider(
  "converges lifecycle rules, publicAccessPrevention, and softDeleteRetentionSeconds",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const bucketOf = (options: {
        lifecycle?: GCP.Storage.BucketLifecycleRule[];
        publicAccessPrevention?: GCP.Storage.BucketPublicAccessPrevention;
        softDeleteRetentionSeconds?: number;
        versioning?: boolean;
      }) =>
        GCP.Storage.Bucket("Managed", {
          location: "US-CENTRAL1",
          uniformBucketLevelAccess: true,
          forceDestroy: true,
          ...options,
        });

      const firstRules: GCP.Storage.BucketLifecycleRule[] = [
        { action: { type: "Delete" }, condition: { age: 1 } },
      ];
      const secondRules: GCP.Storage.BucketLifecycleRule[] = [
        { action: { type: "Delete" }, condition: { daysSinceNoncurrentTime: 30 } },
      ];

      const created = yield* stack.deploy(
        bucketOf({
          lifecycle: firstRules,
          publicAccessPrevention: "enforced",
          softDeleteRetentionSeconds: 0,
        }),
      );
      expect(created.lifecycle).toEqual(firstRules);
      expect(created.publicAccessPrevention).toEqual("enforced");
      expect(created.softDeleteRetentionSeconds).toEqual(0);

      const liveCreated = yield* storage.getBuckets({
        bucket: created.bucketName,
        projection: "full",
      });
      expect(liveCreated.lifecycle?.rule).toEqual(firstRules);
      expect(liveCreated.iamConfiguration?.publicAccessPrevention).toEqual("enforced");
      expect(Number(liveCreated.softDeletePolicy?.retentionDurationSeconds ?? 0)).toEqual(0);

      expect(
        (yield* stack.plan(
          bucketOf({
            lifecycle: firstRules,
            publicAccessPrevention: "enforced",
            softDeleteRetentionSeconds: 0,
          }),
        )).resources.Managed,
      ).toMatchObject({ action: "noop" });

      const updated = yield* stack.deploy(
        bucketOf({
          versioning: true,
          lifecycle: secondRules,
          publicAccessPrevention: "inherited",
          softDeleteRetentionSeconds: 604_800,
        }),
      );
      expect(updated.bucketName).toEqual(created.bucketName);
      expect(updated.lifecycle).toEqual(secondRules);
      expect(updated.publicAccessPrevention).toEqual("inherited");
      expect(updated.softDeleteRetentionSeconds).toEqual(604_800);

      const liveUpdated = yield* storage.getBuckets({
        bucket: created.bucketName,
        projection: "full",
      });
      expect(liveUpdated.lifecycle?.rule).toEqual(secondRules);
      expect(liveUpdated.iamConfiguration?.publicAccessPrevention).toEqual("inherited");
      expect(Number(liveUpdated.softDeletePolicy?.retentionDurationSeconds ?? 0)).toEqual(604_800);

      // `lifecycle: []` clears all lifecycle rules.
      const cleared = yield* stack.deploy(
        bucketOf({
          versioning: true,
          lifecycle: [],
          publicAccessPrevention: "inherited",
          softDeleteRetentionSeconds: 604_800,
        }),
      );
      expect(cleared.lifecycle).toBeUndefined();
      const liveCleared = yield* storage.getBuckets({
        bucket: created.bucketName,
        projection: "full",
      });
      expect(liveCleared.lifecycle?.rule ?? []).toEqual([]);

      yield* stack.destroy();
      expect(yield* waitUntilGone(created.bucketName)).toEqual("gone");
    }).pipe(logLevel),
  { tags: ["provider:gcp", "provider:gcp:storage", "live"], timeout: 180_000 },
);

import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as YandexCloud from "@alchemy.run/yandex-cloud";
import { Bucket } from "@alchemy.run/yandex-cloud/Storage";
import * as S3 from "@distilled.cloud/s3";
import * as AwsCompatible from "@distilled.cloud/yandex-cloud/AwsCompatible";
import * as storage from "@distilled.cloud/yandex-cloud/storage_bucket";
import * as Effect from "effect/Effect";
import * as Schedule from "effect/Schedule";

const { test } = Test.make({ providers: YandexCloud.providers() });

const tags = ["provider:yandex-cloud", "provider:yandex-cloud:storage", "live"];

const s3 = Effect.provide(AwsCompatible.layerS3());

const getBucket = (name: string) =>
  storage.getBucket({ name, view: "VIEW_FULL" }).pipe(
    Effect.map((bucket) => bucket as storage.Bucket | undefined),
    Effect.catchTag("NotFound", () => Effect.succeed(undefined)),
  );

/** Wait until the bucket's settings read back as `until` says (bounded). */
const settled = (name: string, until: (bucket: storage.Bucket | undefined) => boolean) =>
  getBucket(name).pipe(Effect.repeat({ schedule: Schedule.spaced("3 seconds"), until, times: 10 }));

const tagsOf = (bucket: storage.Bucket | undefined) =>
  Object.fromEntries((bucket?.tags ?? []).map((tag) => [tag.key, tag.value]));

test.provider(
  "create, update, and delete a bucket",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const bucket = yield* stack.deploy(Bucket("Assets", { tags: { env: "test" } }));
      const { folderId } = yield* YandexCloud.YandexCloudEnvironment.current;

      const created = yield* getBucket(bucket.bucketName);
      expect(created?.folderId).toBe(folderId);
      // Access bindings are keyed by the bucket's id.
      expect(bucket.bucketId).toBe(created?.resourceId);
      expect(bucket.bucketId.length).toBeGreaterThan(0);
      expect(created?.anonymousAccessFlags?.read ?? false).toBe(false);
      expect(tagsOf(created)).toMatchObject({ env: "test", alchemy_id: "assets" });
      expect(bucket.bucketDomainName).toBe(`${bucket.bucketName}.storage.yandexcloud.net`);
      expect(bucket.bucketName).toMatch(/^[a-z0-9][-a-z0-9.]{1,61}[a-z0-9]$/);

      const updated = yield* stack.deploy(
        Bucket("Assets", {
          versioning: "Enabled",
          anonymousAccess: { read: true },
          tags: { env: "prod" },
        }),
      );
      expect(updated.bucketName).toBe(bucket.bucketName);
      expect(updated.versioning).toBe("Enabled");
      const observed = yield* settled(
        bucket.bucketName,
        (found) => found?.versioning === "VERSIONING_ENABLED" && tagsOf(found).env === "prod",
      );
      expect(observed?.versioning).toBe("VERSIONING_ENABLED");
      expect(observed?.anonymousAccessFlags?.read).toBe(true);
      expect(tagsOf(observed).env).toBe("prod");

      yield* stack.destroy();
      expect(yield* getBucket(bucket.bucketName)).toBeUndefined();
    }),
  { tags, timeout: 180_000 },
);

test.provider(
  "forceDestroy empties a versioned bucket before deleting it",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const bucket = yield* stack.deploy(
        Bucket("ForceDestroy", { versioning: "Enabled", forceDestroy: true }),
      );
      // Two versions of one key, so delete must remove versions, not just keys.
      yield* S3.putObject({ Bucket: bucket.bucketName, Key: "a.txt", Body: "one" }).pipe(s3);
      yield* S3.putObject({ Bucket: bucket.bucketName, Key: "a.txt", Body: "two" }).pipe(s3);

      yield* stack.destroy();
      expect(yield* getBucket(bucket.bucketName)).toBeUndefined();
    }),
  { tags, timeout: 180_000 },
);

test.provider(
  "a bucket with objects is not deleted without forceDestroy",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const bucket = yield* stack.deploy(Bucket("Keep", {}));
      yield* S3.putObject({ Bucket: bucket.bucketName, Key: "keep.txt", Body: "data" }).pipe(s3);

      const error = yield* stack.destroy().pipe(Effect.flip);
      expect(error).toBeDefined();
      expect(yield* getBucket(bucket.bucketName)).toBeDefined();

      // Opting in afterwards lets the destroy through.
      yield* S3.deleteObject({ Bucket: bucket.bucketName, Key: "keep.txt" }).pipe(s3);
      yield* stack.destroy();
      expect(yield* getBucket(bucket.bucketName)).toBeUndefined();
    }),
  { tags, timeout: 180_000 },
);

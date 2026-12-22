import * as Cloudflare from "@alchemy.run/cloudflare";
import { CloudflareEnvironment } from "@alchemy.run/cloudflare/CloudflareEnvironment";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as r2 from "@distilled.cloud/cloudflare/r2";
import { Action } from "alchemy/Action";
import * as Effect from "effect/Effect";
import { MinimumLogLevel } from "effect/References";
import * as Schedule from "effect/Schedule";
import * as Stream from "effect/Stream";

const { test } = Test.make({ providers: Cloudflare.providers() });

const logLevel = Effect.provideService(MinimumLogLevel, process.env.DEBUG ? "Debug" : "Info");

// R2 is eventually consistent — a freshly written object can read back `null`
// for a moment. Bounded spaced retry so a real failure surfaces fast.
const readBack = Schedule.max([Schedule.spaced("1 second"), Schedule.recurs(15)]);

const listKeys = (accountId: string, bucketName: string) =>
  r2.listObjects.items({ accountId, bucketName, perPage: 1000 }).pipe(
    Stream.filter((o): o is typeof o & { key: string } => typeof o.key === "string"),
    Stream.map((o) => o.key),
    Stream.runCollect,
    Effect.map((keys) => Array.from(keys).sort()),
  );

// Binding an R2 bucket inside an Action via `ReadWriteBucketLocal` — the local
// (current-credentials) implementation of the `ReadWriteBucket` binding.
// Exercises the client (put/get/list/delete) and the accessor mechanism
// (`yield* bucket.bucketName` resolved at apply time).
test.provider(
  "ReadWriteBucketLocal: seed and read a bucket from an Action",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const out = yield* stack.deploy(
        Effect.gen(function* () {
          const bucket = yield* Cloudflare.R2.Bucket("SeedBucket", {
            forceDestroy: true,
          });

          const Seed = Action(
            "Seed",
            Effect.gen(function* () {
              const r2 = yield* Cloudflare.R2.ReadWriteBucket(bucket);
              // Accessor — resolved at apply time against the tracker.
              const bucketName = yield* bucket.bucketName;

              return Effect.fn(function* () {
                yield* r2.put("hello.txt", "Hello, World!").pipe(Effect.orDie);
                yield* r2.put("greeting/hi.txt", "hi").pipe(Effect.orDie);

                // Read back with bounded retry (eventual consistency).
                const value = yield* r2.get("hello.txt").pipe(
                  Effect.flatMap((o) => (o ? o.text() : Effect.succeed<string | null>(null))),
                  Effect.orDie,
                  Effect.repeat({
                    schedule: readBack,
                    until: (v) => v !== null,
                  }),
                );

                const listed = yield* r2.list().pipe(Effect.orDie);
                const keys = listed.objects.map((o) => o.key).sort();

                const head = yield* r2.head("hello.txt").pipe(Effect.orDie);

                yield* r2.delete("hello.txt").pipe(Effect.orDie);
                yield* r2.delete("greeting/hi.txt").pipe(Effect.orDie);

                const afterDelete = yield* r2.head("hello.txt").pipe(
                  Effect.orDie,
                  Effect.repeat({
                    schedule: readBack,
                    until: (o) => o === null,
                  }),
                );

                return {
                  bucketName: yield* bucketName,
                  value,
                  keys,
                  headExists: head !== null,
                  deleted: afterDelete === null,
                };
              });
            }).pipe(Effect.provide(Cloudflare.R2.ReadWriteBucketLocal)),
          );

          return yield* Seed({});
        }),
      );

      expect(out.bucketName).toBeTruthy();
      expect(out.value).toBe("Hello, World!");
      expect(out.keys).toEqual(["greeting/hi.txt", "hello.txt"]);
      expect(out.headExists).toBe(true);
      expect(out.deleted).toBe(true);

      yield* stack.destroy();
    }).pipe(logLevel),
  {
    tags: ["provider:cloudflare", "provider:cloudflare:r2", "live"],
    timeout: 120_000,
  },
);

test.provider(
  "ReadWriteBucketLocal: delete([]) is a no-op",
  (stack) =>
    Effect.gen(function* () {
      const cfEnv = yield* CloudflareEnvironment;
      const { accountId } = yield* cfEnv;

      yield* stack.destroy();

      const out = yield* stack.deploy(
        Effect.gen(function* () {
          const bucket = yield* Cloudflare.R2.Bucket("EmptyDeleteBucket", {
            forceDestroy: true,
          });

          const DeleteEmpty = Action(
            "DeleteEmpty",
            Effect.gen(function* () {
              const client = yield* Cloudflare.R2.ReadWriteBucket(bucket);
              const bucketName = yield* bucket.bucketName;

              return Effect.fn(function* () {
                yield* client.put("keep.txt", "keep");
                yield* client.delete([]);
                const name = yield* bucketName;
                return { bucketName: name };
              });
            }).pipe(Effect.provide(Cloudflare.R2.ReadWriteBucketLocal)),
          );

          return yield* DeleteEmpty({});
        }),
      );

      const remaining = yield* listKeys(accountId, out.bucketName).pipe(
        Effect.repeat({
          schedule: readBack,
          until: (keys) => keys.includes("keep.txt"),
        }),
      );
      expect(remaining).toEqual(["keep.txt"]);

      yield* stack.destroy();
    }).pipe(logLevel),
  {
    tags: ["provider:cloudflare", "provider:cloudflare:r2", "live"],
    timeout: 120_000,
  },
);

test.provider(
  "ReadWriteBucketLocal: delete chunks batches over 1000 keys",
  (stack) =>
    Effect.gen(function* () {
      const cfEnv = yield* CloudflareEnvironment;
      const { accountId } = yield* cfEnv;

      yield* stack.destroy();

      const out = yield* stack.deploy(
        Effect.gen(function* () {
          const bucket = yield* Cloudflare.R2.Bucket("ChunkedDeleteBucket", {
            forceDestroy: true,
          });

          const DeleteChunked = Action(
            "DeleteChunked",
            Effect.gen(function* () {
              const client = yield* Cloudflare.R2.ReadWriteBucket(bucket);
              const bucketName = yield* bucket.bucketName;

              return Effect.fn(function* () {
                yield* client.put("batch-1.txt", "one");
                yield* client.put("batch-2.txt", "two");
                yield* client.put("keep.txt", "keep");
                // R2's bulkDeleteObjects rejects > 1000 keys atomically (code 10027)
                // and deduplicates repeated keys within a batch, so 1000x batch-1 +
                // 5x batch-2 forces two batches while keeping PUT volume tiny.
                const keys = [
                  ...Array.from({ length: 1000 }, () => "batch-1.txt"),
                  ...Array.from({ length: 5 }, () => "batch-2.txt"),
                ];
                yield* client.delete(keys);
                const name = yield* bucketName;
                return { bucketName: name };
              });
            }).pipe(Effect.provide(Cloudflare.R2.ReadWriteBucketLocal)),
          );

          return yield* DeleteChunked({});
        }),
      );

      const remaining = yield* listKeys(accountId, out.bucketName).pipe(
        Effect.repeat({
          schedule: readBack,
          until: (keys) => keys.length === 1 && keys[0] === "keep.txt",
        }),
      );
      expect(remaining).toEqual(["keep.txt"]);

      yield* stack.destroy();
    }).pipe(logLevel),
  {
    tags: ["provider:cloudflare", "provider:cloudflare:r2", "live"],
    timeout: 120_000,
  },
);

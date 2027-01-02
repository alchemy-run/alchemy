import * as Cloudflare from "@alchemy.run/cloudflare";
import { CloudflareEnvironment } from "@alchemy.run/cloudflare/CloudflareEnvironment";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as r2 from "@distilled.cloud/cloudflare/r2";
import { Action } from "alchemy/Action";
import * as Effect from "effect/Effect";
import * as Predicate from "effect/Predicate";
import { MinimumLogLevel } from "effect/References";
import * as Result from "effect/Result";
import * as Schedule from "effect/Schedule";
import * as Stream from "effect/Stream";

const { test } = Test.make({ providers: Cloudflare.providers() });

const logLevel = Effect.provideService(MinimumLogLevel, process.env.DEBUG ? "Debug" : "Info");

// R2 is eventually consistent — a freshly written object can read back `null`
// for a moment. Bounded spaced retry so a real failure surfaces fast.
const readBack = Schedule.max([Schedule.spaced("1 second"), Schedule.recurs(15)]);

const listKeys = (accountId: string, bucketName: string) =>
  r2.listObjects.items({ accountId, bucketName, perPage: 1000 }).pipe(
    Stream.filter(
      (o): o is typeof o & { key: string } => typeof o.key === "string" && o.key !== "",
    ),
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
  "ReadWriteBucketLocal: delete(string[]) ignores missing keys",
  (stack) =>
    Effect.gen(function* () {
      const cfEnv = yield* CloudflareEnvironment;
      const { accountId } = yield* cfEnv;

      yield* stack.destroy();

      const out = yield* stack.deploy(
        Effect.gen(function* () {
          const bucket = yield* Cloudflare.R2.Bucket("MissingDeleteBucket", {
            forceDestroy: true,
          });

          const DeleteMissing = Action(
            "DeleteMissing",
            Effect.gen(function* () {
              const client = yield* Cloudflare.R2.ReadWriteBucket(bucket);
              const bucketName = yield* bucket.bucketName;

              return Effect.fn(function* () {
                yield* client.put("present.txt", "present");
                yield* client.put("keep.txt", "keep");
                yield* client.delete(["present.txt", "missing-1.txt", "missing-2.txt"]);
                yield* client.delete(["missing-only.txt"]);
                const name = yield* bucketName;
                return { bucketName: name };
              });
            }).pipe(Effect.provide(Cloudflare.R2.ReadWriteBucketLocal)),
          );

          return yield* DeleteMissing({});
        }),
      );

      const remaining = yield* listKeys(accountId, out.bucketName).pipe(
        Effect.repeat({
          schedule: Schedule.max([Schedule.spaced("1 second"), Schedule.recurs(10)]),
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

test.provider(
  "ReadWriteBucketLocal: delete(string[]) fails on mixed missing and locked keys",
  (stack) =>
    Effect.gen(function* () {
      const cfEnv = yield* CloudflareEnvironment;
      const { accountId } = yield* cfEnv;

      yield* stack.destroy();

      const out = yield* stack.deploy(
        Effect.gen(function* () {
          const bucket = yield* Cloudflare.R2.Bucket("MixedLockedDeleteBucket", {
            forceDestroy: true,
            locks: [
              {
                id: "short-lock",
                enabled: true,
                prefix: "locked/",
                condition: { type: "Age", maxAgeSeconds: 10 },
              },
            ],
          });

          const DeleteMixedLocked = Action(
            "DeleteMixedLocked",
            Effect.gen(function* () {
              const client = yield* Cloudflare.R2.ReadWriteBucket(bucket);
              const bucketName = yield* bucket.bucketName;

              return Effect.fn(function* () {
                yield* client.put("locked/a.txt", "locked");
                // R2 returns HTTP 200 with errors[0]=10007 (missing) and
                // errors[1]=10069 (locked); ignoreMissingKeys must re-fail
                // instead of swallowing the lock refusal.
                const outcome = yield* Effect.result(
                  client.delete(["missing.txt", "locked/a.txt"]),
                );
                return {
                  bucketName: yield* bucketName,
                  isNoSuchKey:
                    Result.isFailure(outcome) &&
                    Predicate.isTagged(outcome.failure.cause, "NoSuchKey"),
                };
              });
            }).pipe(Effect.provide(Cloudflare.R2.ReadWriteBucketLocal)),
          );

          return yield* DeleteMixedLocked({});
        }),
      );

      // Always wait out the 10s Age lock before destroying so an assertion
      // failure inside the lock window never leaves a locked bucket for
      // `test.provider`'s teardown to fail on.
      yield* Effect.gen(function* () {
        expect(out.isNoSuchKey).toBe(true);
        const remaining = yield* listKeys(accountId, out.bucketName).pipe(
          Effect.repeat({
            schedule: Schedule.max([Schedule.spaced("1 second"), Schedule.recurs(10)]),
            until: (keys) => keys.includes("locked/a.txt"),
          }),
        );
        expect(remaining).toEqual(["locked/a.txt"]);
      }).pipe(Effect.ensuring(Effect.sleep("12 seconds")));

      yield* stack.destroy();
    }).pipe(logLevel),
  {
    tags: ["provider:cloudflare", "provider:cloudflare:r2", "live"],
    timeout: 120_000,
  },
);

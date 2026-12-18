import * as AWS from "@alchemy.run/aws";
import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Fly from "@alchemy.run/fly";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as Layer from "effect/Layer";
import * as Schedule from "effect/Schedule";
import S3BenchEcs, { BenchCluster } from "./fixtures/s3-bench-ecs.ts";
import S3BenchFly from "./fixtures/s3-bench-fly.ts";
import S3BenchWorker from "./fixtures/s3-bench-worker.ts";
import S3Bench, { SIZE, type Timing, TRANSFERS } from "./fixtures/s3-bench.ts";

const { test } = Test.make({
  providers: Layer.mergeAll(AWS.providers(), Cloudflare.providers(), Fly.providers()),
});

const MIB = 1024 * 1024;

/** Each transfer, twice, against a deployed bench's URL. */
const rounds = (url: string) =>
  Effect.gen(function* () {
    for (const round of [1, 2]) {
      for (const op of TRANSFERS) {
        const { bytes, millis } = (yield* HttpClient.get(`${url}?op=${op}`).pipe(
          Effect.timeout("120 seconds"),
          Effect.flatMap((res) =>
            res.status === 200
              ? res.json
              : Effect.flatMap(res.text, (text) =>
                  Effect.fail(new Error(`${op} ${res.status}: ${text}`)),
                ),
          ),
          // A new function URL takes a few seconds to answer.
          Effect.retry({ schedule: Schedule.spaced("3 seconds"), times: 2 }),
        )) as unknown as Timing;
        // Every transfer arrives whole.
        expect(bytes).toBe(SIZE);
        yield* Effect.logInfo(
          `[bench] round ${round}, ${op.padEnd(9)} ${(millis / 1000).toFixed(2)}s (${((bytes / MIB / millis) * 1000).toFixed(1)} MiB/s of ${bytes / MIB} MiB)`,
        );
      }
    }
  });

// 16 MiB each way, through the bindings, a presigned URL and the gateway's
// proxy, twice. The docs' "Choosing a gateway host" quotes these numbers.
test.provider.skipIf(!!process.env.FAST)(
  "bench: S3 through a Lambda Web Function gateway — bindings, a presigned URL, the proxy",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const bench = yield* stack.deploy(S3Bench);
      yield* rounds(bench.functionUrl!);
      yield* stack.destroy();
    }),
  { tags: ["provider:aws", "provider:aws:lambda", "provider:aws:s3", "live"], timeout: 900_000 },
);

test.provider.skipIf(!!process.env.FAST)(
  "bench: S3 through an ECS Service gateway — bindings, a presigned URL, the proxy",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const bench = yield* stack.deploy(
        Effect.gen(function* () {
          yield* BenchCluster;
          return yield* S3BenchEcs;
        }),
      );
      yield* rounds(bench.functionUrl!);
      yield* stack.destroy();
    }),
  {
    tags: ["provider:aws", "provider:aws:ecs", "provider:aws:lambda", "provider:aws:s3", "live"],
    timeout: 1_500_000,
  },
);

test.provider.skipIf(!!process.env.FAST)(
  "bench: S3 through a Fly Service gateway — bindings, a presigned URL, the proxy",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const bench = yield* stack.deploy(S3BenchFly);
      yield* rounds(bench.functionUrl!);
      yield* stack.destroy();
    }),
  {
    tags: ["provider:aws", "provider:aws:lambda", "provider:aws:s3", "provider:fly", "live"],
    timeout: 1_500_000,
  },
);

test.provider.skipIf(!!process.env.FAST)(
  "bench: S3 through a Cloudflare Worker gateway — bindings, a presigned URL, the proxy",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const bench = yield* stack.deploy(S3BenchWorker);
      yield* rounds(bench.functionUrl!);
      yield* stack.destroy();
    }),
  {
    tags: ["provider:aws", "provider:aws:lambda", "provider:aws:s3", "provider:cloudflare", "live"],
    timeout: 1_500_000,
  },
);

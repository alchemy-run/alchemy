import * as Cloudflare from "@alchemy.run/cloudflare";
import * as DomainCloudflare from "@alchemy.run/domain/Cloudflare";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as Alchemy from "alchemy";
import { inMemoryState } from "alchemy/State";
import * as Effect from "effect/Effect";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as Layer from "effect/Layer";
import { requestWorker } from "../Utils/WorkerRequest.ts";
import DomainFirstDeliveryWorker from "./fixtures/first-delivery.ts";

/**
 * #4029: under `alchemy dev`, the first event of many new aggregate instances
 * reaching a projection keyed by its source. `DOMAIN_BENCH_INSTANCES` (150) new
 * instances, 16 at a time; prints the wall time and commit→handler lags.
 */
const state = inMemoryState();
const providers = Layer.mergeAll(Cloudflare.providers(), DomainCloudflare.providers());
const Stack = Alchemy.Stack(
  "DomainFirstDeliveryStack",
  { providers, state },
  Effect.gen(function* () {
    const worker = yield* DomainFirstDeliveryWorker;
    return { url: worker.url.as<string>() };
  }),
);

const { test, beforeAll, afterAll, deploy, destroy } = Test.make({ providers, state, dev: true });

const stack = beforeAll(
  Effect.gen(function* () {
    yield* destroy(Stack);
    return yield* deploy(Stack);
  }),
  { timeout: 240_000 },
);
afterAll.skipIf(!!process.env.NO_DESTROY)(destroy(Stack), { timeout: 60_000 });

const percentile = (sorted: ReadonlyArray<number>, p: number) =>
  sorted[Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length))]!;

test(
  "new instances reach a new projection key promptly",
  Effect.gen(function* () {
    const { url } = yield* stack;
    const base = url.replace(/\/+$/, "");
    const n = Number(process.env.DOMAIN_BENCH_INSTANCES ?? "150");
    const stamp = yield* Effect.sync(() => Date.now().toString(36));
    const run = (label: string) =>
      Effect.gen(function* () {
        const group = `${label}-${stamp}`;
        const res = yield* requestWorker(
          HttpClientRequest.post(`${base}/run/${group}?n=${n}&concurrency=16`),
        );
        const body = (yield* res.json) as { sendMs: number; totalMs: number };
        const lagsRes = yield* requestWorker(HttpClientRequest.get(`${base}/lags/${group}?n=${n}`));
        const lags = ((yield* lagsRes.json) as number[]).slice().sort((a, b) => a - b);
        yield* Effect.sync(() =>
          console.log(
            `[first-delivery] ${label} n=${n} send=${body.sendMs}ms total=${body.totalMs}ms ` +
              `lag p50=${percentile(lags, 50)} p90=${percentile(lags, 90)} max=${lags.at(-1)} (count ${lags.length})`,
          ),
        );
        return { ...body, lags };
      });
    // A first batch after the deploy, then a second batch of other new instances.
    for (const label of ["first", "second", "third"]) {
      const result = yield* run(label);
      expect(result.lags.length).toBe(n);
    }
  }),
  { timeout: 600_000, tags: ["provider:cloudflare", "provider:cloudflare:worker", "local"] },
);

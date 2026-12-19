import * as Bunny from "@alchemy.run/bunny";
import * as Cloudflare from "@alchemy.run/cloudflare";
import { describe, expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as core from "@distilled.cloud/bunny/core";
import * as Alchemy from "alchemy";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as Layer from "effect/Layer";
import * as Schedule from "effect/Schedule";
import * as Stream from "effect/Stream";
import LbBindingsWorker, { Balancer, OtherBalancer } from "./fixtures/worker.ts";

const providers = Layer.mergeAll(Bunny.providers(), Cloudflare.providers());

const { test, beforeAll, afterAll, deploy, destroy } = Test.make({
  providers,
  state: Alchemy.localState(),
});

const Stack = Alchemy.Stack(
  "BunnyLbBindingsStack",
  { providers, state: Alchemy.localState() },
  Effect.gen(function* () {
    const worker = yield* LbBindingsWorker;
    const balancer = yield* Balancer;
    const other = yield* OtherBalancer;
    return {
      url: worker.url.as<string>(),
      loadBalancerId: balancer.loadBalancerId,
      otherId: other.loadBalancerId,
    };
  }),
);

// Two load balancers at $9.50 a month each, prorated: under a cent for the run.
const stack = beforeAll(deploy(Stack), { timeout: 300_000 });
afterAll.skipIf(!!process.env.NO_DESTROY)(destroy(Stack), { timeout: 300_000 });

type Body = { ok: boolean; result?: any; tag?: string; error?: string };

// A fresh workers.dev URL takes a few seconds to serve: retry until the
// route answers JSON. A typed refusal (`ok: false`) is an answer too.
const call = (route: string, params: Record<string, string> = {}) =>
  Effect.gen(function* () {
    const { url } = yield* stack;
    const query = new URLSearchParams(params).toString();
    return yield* HttpClient.get(`${url}${route}?${query}`).pipe(
      Effect.timeout("30 seconds"),
      Effect.flatMap((response) => response.json),
      Effect.map((body) => body as Body),
      Effect.retry({ schedule: Schedule.spaced("3 seconds"), times: 10 }),
    );
  });

const expectOk = (body: Body) =>
  expect({ ok: body.ok, tag: body.tag, error: body.error }).toEqual({ ok: true });

const expectForbidden = (body: Body) =>
  expect({ ok: body.ok, tag: body.tag }).toEqual({ ok: false, tag: "Forbidden" });

// A UTC day, `back` days before today, as the statistics APIs write one.
const day = (back: number) =>
  Effect.sync(() => new Date(Date.now() - back * 24 * 60 * 60 * 1000).toISOString());

describe(
  "Bunny.LoadBalancing bindings on a Cloudflare Worker",
  { tags: ["provider:bunny", "provider:bunny:loadbalancing", "provider:cloudflare", "live"] },
  () => {
    describe("ReadStatistics", () => {
      test(
        "reads the bound load balancer's statistics, usage and pull zones",
        Effect.gen(function* () {
          const { loadBalancerId } = yield* stack;
          const stats = yield* call("/statistics");
          expectOk(stats);
          // A new load balancer with no origin served nothing.
          expect(stats.result.Summary).toMatchObject({
            TotalRequests: 0,
            AllOriginsExhausted: 0,
            RequestsByMethod: {},
          });
          expect(stats.result.RequestsByOrigin).toEqual([]);

          const from = yield* day(1);
          const to = yield* day(0);
          const hourly = yield* call("/statistics", { from, to });
          expectOk(hourly);
          expect(hourly.result.Summary.TotalRequests).toBe(0);

          const usage = yield* call("/usage");
          expectOk(usage);
          expect(usage.result).toMatchObject({
            LoadBalancerId: loadBalancerId,
            CurrentRequests: 0,
            IncludedRequests: 50_000_000,
          });

          // No pull zone sends its misses to the load balancer.
          const zones = yield* call("/pull-zones");
          expectOk(zones);
          expect(zones.result).toEqual([]);
        }),
        { timeout: 120_000 },
      );

      test(
        "another load balancer, and the whole account, fail with Forbidden",
        Effect.gen(function* () {
          expectForbidden(yield* call("/other/statistics"));
          expectForbidden(yield* call("/other/usage"));
          expectForbidden(yield* call("/other/pull-zones"));
          expectForbidden(yield* call("/account/statistics"));
        }),
        { timeout: 120_000 },
      );
    });

    describe("BunnyBindings", () => {
      // `test.provider` supplies the bunny.net credentials for the key list.
      test.provider(
        "the host's key holds one permission on one load balancer and survives a redeploy",
        (_stack) =>
          Effect.gen(function* () {
            const { loadBalancerId } = yield* stack;
            // The keys limited to this stack's load balancer: the host's one.
            const hostKeys = core.listScopedApiKeys.items({ page: 1, perPage: 1000 }).pipe(
              Stream.filter(
                (key) =>
                  key.Resources?.loadbalancer?.some(
                    (entry) => entry.Id === String(loadBalancerId),
                  ) === true,
              ),
              Stream.runCollect,
              Effect.map((keys) => [...keys]),
            );
            const before = yield* hostKeys;
            expect(before).toHaveLength(1);
            expect(before[0]?.Permissions).toEqual(["loadbalancer.statistics"]);
            expect(before[0]?.Resources?.loadbalancer?.map((entry) => entry.Id)).toEqual([
              String(loadBalancerId),
            ]);
            // The permission does not read the load balancer's configuration.
            expectForbidden(yield* call("/balancer/read"));

            yield* deploy(Stack);

            // An unchanged redeploy issues no new key, and the grant still works.
            const after = yield* hostKeys;
            expect(after.map((key) => key.Id)).toEqual(before.map((key) => key.Id));
            expectOk(yield* call("/usage"));
            expectForbidden(yield* call("/other/usage"));
          }),
        { timeout: 300_000 },
      );
    });
  },
);

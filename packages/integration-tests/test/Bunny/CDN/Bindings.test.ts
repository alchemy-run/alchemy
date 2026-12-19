import * as Bunny from "@alchemy.run/bunny";
import * as Cloudflare from "@alchemy.run/cloudflare";
import { describe, expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as core from "@distilled.cloud/bunny/core";
import * as storage from "@distilled.cloud/bunny/storage";
import * as Alchemy from "alchemy";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as Layer from "effect/Layer";
import type * as Redacted from "effect/Redacted";
import * as Schedule from "effect/Schedule";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import CdnBindingsWorker, { Origin, OtherZone, Zone } from "./fixtures/bindings-worker.ts";

const providers = Layer.mergeAll(Bunny.providers(), Cloudflare.providers());

const { test, beforeAll, afterAll, deploy, destroy } = Test.make({
  providers,
  state: Alchemy.localState(),
});

const Stack = Alchemy.Stack(
  "BunnyCdnBindingsStack",
  { providers, state: Alchemy.localState() },
  Effect.gen(function* () {
    const worker = yield* CdnBindingsWorker;
    const origin = yield* Origin;
    const zone = yield* Zone;
    const other = yield* OtherZone;
    return {
      url: worker.url.as<string>(),
      zoneId: zone.pullZoneId,
      hostname: zone.hostname,
      otherId: other.pullZoneId,
      storageName: origin.name,
      region: origin.region,
      password: origin.password,
    };
  }),
);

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

// Out-of-band: change the origin's file with the storage zone's own password.
// A new zone's password is refused for its first seconds.
const upload = (path: string, body: string) =>
  Effect.gen(function* () {
    const { storageName, region, password } = yield* stack;
    yield* storage.uploadFile({ storageZoneName: storageName, path, body }).pipe(
      Effect.retry({
        while: (error) => error._tag === "Unauthorized",
        schedule: Schedule.spaced("2 seconds"),
        times: 10,
      }),
      Effect.provide(
        Bunny.storageCredentials({ password: password as Redacted.Redacted<string>, region }),
      ),
    );
  });

// What a visitor gets from the CDN. A new zone's hostname takes a few seconds
// to resolve and serve: a failed fetch reads as no content yet.
const visit = (path: string) =>
  Effect.gen(function* () {
    const { hostname } = yield* stack;
    return yield* HttpClient.get(`https://${hostname}/${path}`).pipe(
      Effect.timeout("15 seconds"),
      Effect.flatMap((response) => response.text),
      Effect.catch(() => Effect.succeed("")),
    );
  });

const visitUntil = (path: string, expected: string) =>
  visit(path).pipe(
    Effect.repeat({
      schedule: Schedule.spaced("3 seconds"),
      until: (text) => text === expected,
      times: 12,
    }),
  );

// A whole-zone purge drops the file the URL-purge case expects to stay
// cached, so the purge cases run one at a time.
const purging = Semaphore.makeUnsafe(1);

/** Cache `path` at the edge as `v1`, then change the origin to `v2`. */
const cacheThenChange = (path: string) =>
  Effect.gen(function* () {
    yield* upload(path, "v1");
    expect(yield* visitUntil(path, "v1")).toBe("v1");
    yield* upload(path, "v2");
    // The CDN still serves what it cached.
    expect(yield* visit(path)).toBe("v1");
  });

describe(
  "Bunny.CDN bindings on a Cloudflare Worker",
  { tags: ["provider:bunny", "provider:bunny:cdn", "provider:cloudflare", "live"] },
  () => {
    describe("PurgeUrl", () => {
      test(
        "a purged URL serves the origin's new content",
        purging.withPermits(1)(
          Effect.gen(function* () {
            yield* cacheThenChange("purge-url.txt");
            expectOk(yield* call("/purge-url", { path: "/purge-url.txt" }));
            expect(yield* visitUntil("purge-url.txt", "v2")).toBe("v2");
          }),
        ),
        { timeout: 120_000 },
      );

      test(
        "a URL of another pull zone fails with Forbidden",
        Effect.gen(function* () {
          expectForbidden(yield* call("/other/purge-url", { path: "/index.html" }));
        }),
        { timeout: 120_000 },
      );
    });

    describe("PurgeCache", () => {
      test(
        "a tag purge leaves untagged files cached, a zone purge drops them",
        purging.withPermits(1)(
          Effect.gen(function* () {
            yield* cacheThenChange("purge-cache.txt");

            expectOk(yield* call("/purge-cache", { tag: "no-file-has-this-tag" }));
            yield* Effect.sleep("5 seconds");
            expect(yield* visit("purge-cache.txt")).toBe("v1");

            expectOk(yield* call("/purge-cache"));
            expect(yield* visitUntil("purge-cache.txt", "v2")).toBe("v2");
          }),
        ),
        { timeout: 120_000 },
      );

      test(
        "another pull zone fails with Forbidden",
        Effect.gen(function* () {
          expectForbidden(yield* call("/other/purge-cache"));
        }),
        { timeout: 120_000 },
      );
    });

    describe("GetStatistics", () => {
      test(
        "reads the bound zone's traffic statistics",
        Effect.gen(function* () {
          const daily = yield* call("/statistics");
          expectOk(daily);
          // The total is the chart's sum.
          expect(daily.result.TotalRequestsServed).toEqual(
            Object.values<number>(daily.result.RequestsServedChart).reduce((a, b) => a + b, 0),
          );
          // 30 days by default, one point per day; `loadErrors` adds the error charts.
          const days = Object.keys(daily.result.RequestsServedChart).length;
          expect(days).toBeGreaterThanOrEqual(28);
          expect(Object.keys(daily.result.Error5xxChart)).toHaveLength(days);

          const hourly = yield* call("/statistics", { hourly: "true" });
          expectOk(hourly);
          expect(Object.keys(hourly.result.RequestsServedChart).length).toBeGreaterThan(days);
        }),
        { timeout: 120_000 },
      );

      test(
        "another pull zone, and the whole account, fail with Forbidden",
        Effect.gen(function* () {
          expectForbidden(yield* call("/other/statistics"));
          expectForbidden(yield* call("/account/statistics"));
        }),
        { timeout: 120_000 },
      );
    });

    describe("GetOptimizerStatistics", () => {
      test(
        "reads the bound zone's optimizer statistics",
        Effect.gen(function* () {
          const body = yield* call("/optimizer-statistics");
          expectOk(body);
          // The optimizer is off on the zone: zeros, one chart point per day.
          expect(body.result.TotalRequestsOptimized).toBe(0);
          expect(Object.keys(body.result.AverageCompressionChart).length).toBeGreaterThanOrEqual(
            28,
          );
        }),
        { timeout: 120_000 },
      );

      test(
        "another pull zone fails with Forbidden",
        Effect.gen(function* () {
          expectForbidden(yield* call("/other/optimizer-statistics"));
        }),
        { timeout: 120_000 },
      );
    });

    describe("GetOriginShieldQueueStatistics", () => {
      test(
        "reads the bound zone's origin shield queue statistics",
        Effect.gen(function* () {
          const body = yield* call("/origin-shield-queue-statistics");
          expectOk(body);
          const concurrent = Object.keys(body.result.ConcurrentRequestsChart);
          expect(concurrent.length).toBeGreaterThanOrEqual(28);
          expect(Object.keys(body.result.QueuedRequestsChart)).toEqual(concurrent);
        }),
        { timeout: 120_000 },
      );
    });

    describe("GetSafeHopStatistics", () => {
      test(
        "reads the bound zone's SafeHop statistics",
        Effect.gen(function* () {
          const body = yield* call("/safe-hop-statistics");
          expectOk(body);
          expect(body.result.TotalRequestsRetried).toBe(0);
          expect(Object.keys(body.result.RequestsRetriedChart).length).toBeGreaterThanOrEqual(28);
        }),
        { timeout: 120_000 },
      );
    });

    describe("BunnyBindings", () => {
      // `test.provider` supplies the bunny.net credentials for the key list.
      test.provider(
        "the host's key holds two permissions on one zone and survives a redeploy",
        (_stack) =>
          Effect.gen(function* () {
            const { zoneId } = yield* stack;
            // The keys limited to this stack's zone: the host's one.
            const hostKeys = core.listScopedApiKeys.items({ page: 1, perPage: 1000 }).pipe(
              Stream.filter(
                (key) =>
                  key.Resources?.pullzone?.some((entry) => entry.Id === String(zoneId)) === true,
              ),
              Stream.runCollect,
              Effect.map((keys) => [...keys]),
            );
            const before = yield* hostKeys;
            expect(before).toHaveLength(1);
            expect([...(before[0]?.Permissions ?? [])].sort()).toEqual([
              "pullzone.purge",
              "pullzone.statistics",
            ]);
            expect(before[0]?.Resources?.pullzone?.map((entry) => entry.Id)).toEqual([
              String(zoneId),
            ]);
            // Neither permission reads the zone's configuration.
            expectForbidden(yield* call("/zone/read"));

            yield* deploy(Stack);

            // An unchanged redeploy issues no new key, and the grants still work.
            const after = yield* hostKeys;
            expect(after.map((key) => key.Id)).toEqual(before.map((key) => key.Id));
            expectOk(yield* call("/purge-url", { path: "/redeploy.txt" }));
            expectOk(yield* call("/statistics"));
            expectForbidden(yield* call("/other/purge-cache"));
          }),
        { timeout: 300_000 },
      );
    });
  },
);

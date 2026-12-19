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
import LoggingBindingsWorker, { OtherZone, Zone } from "./fixtures/worker.ts";

const providers = Layer.mergeAll(Bunny.providers(), Cloudflare.providers());

const { test, beforeAll, afterAll, deploy, destroy } = Test.make({
  providers,
  state: Alchemy.localState(),
});

const Stack = Alchemy.Stack(
  "BunnyLoggingBindingsStack",
  { providers, state: Alchemy.localState() },
  Effect.gen(function* () {
    const worker = yield* LoggingBindingsWorker;
    const zone = yield* Zone;
    const other = yield* OtherZone;
    return {
      url: worker.url.as<string>(),
      zoneId: zone.pullZoneId,
      hostname: zone.hostname,
      otherId: other.pullZoneId,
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

// Today in UTC, as each API writes a day.
const today = Effect.sync(() => {
  const [year = "", month = "", day = ""] = new Date().toISOString().slice(0, 10).split("-");
  return { legacy: `${month}-${day}-${year.slice(2)}`, originErrors: `${month}-${day}-${year}` };
});

// Request `path` through the zone until bunny.net's edge answers for it (a
// new zone's hostname takes a few seconds to resolve). The origin does not
// resolve, so the answer is a 502.
const visit = (path: string) =>
  Effect.gen(function* () {
    const { hostname } = yield* stack;
    return yield* HttpClient.get(`https://${hostname}${path}`).pipe(
      Effect.timeout("15 seconds"),
      Effect.map((response) => response.status),
      Effect.catch(() => Effect.succeed(0)),
      Effect.repeat({
        schedule: Schedule.spaced("3 seconds"),
        until: (status) => status === 502,
        times: 12,
      }),
    );
  });

/** Call `route` until its answer passes `until`: logs trail a request by seconds. */
const callUntil = (route: string, params: Record<string, string>, until: (body: Body) => boolean) =>
  call(route, params).pipe(
    Effect.repeat({ schedule: Schedule.spaced("4 seconds"), until, times: 12 }),
  );

describe(
  "Bunny.Logging bindings on a Cloudflare Worker",
  { tags: ["provider:bunny", "provider:bunny:logging", "provider:cloudflare", "live"] },
  () => {
    describe("ReadLogs", () => {
      test(
        "lists a request made through the zone, filtered by status, and downloads the day",
        Effect.gen(function* () {
          const { zoneId } = yield* stack;
          expect(yield* visit("/read-logs.txt")).toBe(502);

          const logged = (body: Body) =>
            body.ok &&
            body.result.entries.some((entry: { path: string }) => entry.path === "/read-logs.txt");
          const listed = yield* callUntil("/logs/list", { status: "5xx" }, logged);
          expectOk(listed);
          expect(listed.result.pullZoneId).toBe(zoneId);
          expect(listed.result.entries).toContainEqual({
            path: "/read-logs.txt",
            statusCode: 502,
            pullZoneId: zoneId,
          });

          // The request was not a 2xx.
          const successes = yield* call("/logs/list", { status: "2xx" });
          expectOk(successes);
          expect(successes.result.entries).toEqual([]);

          const { legacy } = yield* today;
          const day = yield* callUntil("/logs/day", { date: legacy }, (body) => body.ok);
          expectOk(day);
          expect(day.result).toContain("/read-logs.txt");
          expect(day.result).toContain(`|502|`);
        }),
        { timeout: 120_000 },
      );

      test(
        "a badly written day fails with BadRequest",
        Effect.gen(function* () {
          const body = yield* call("/logs/day", { date: "not-a-date" });
          expect({ ok: body.ok, tag: body.tag }).toEqual({ ok: false, tag: "BadRequest" });
        }),
        { timeout: 120_000 },
      );

      test(
        "another pull zone fails with Forbidden",
        Effect.gen(function* () {
          const { legacy } = yield* today;
          expectForbidden(yield* call("/other/logs/list"));
          expectForbidden(yield* call("/other/logs/day", { date: legacy }));
        }),
        { timeout: 120_000 },
      );
    });

    describe("ReadOriginErrors", () => {
      test(
        "reads the bound zone's origin errors of a day",
        Effect.gen(function* () {
          const { originErrors } = yield* today;
          const listed = yield* call("/origin-errors", { date: originErrors });
          expectOk(listed);
          expect(Array.isArray(listed.result)).toBe(true);
        }),
        { timeout: 120_000 },
      );

      // An origin error reaches the log about two minutes after its request
      // (measured 2026-12-19: 110 to 120 seconds).
      test.skipIf(!process.env.BUNNY_TEST_SLOW)(
        "lists the origin error of a request made through the zone",
        Effect.gen(function* () {
          expect(yield* visit("/read-origin-errors.txt")).toBe(502);

          const { originErrors } = yield* today;
          const listed = yield* call("/origin-errors", { date: originErrors }).pipe(
            Effect.repeat({
              schedule: Schedule.spaced("15 seconds"),
              until: (body) => body.ok && body.result.length > 0,
              times: 12,
            }),
          );
          expectOk(listed);
          expect(listed.result[0]).toMatchObject({ StatusCode: "502", Method: "GET" });
        }),
        { timeout: 240_000 },
      );

      test(
        "another pull zone fails with Forbidden",
        Effect.gen(function* () {
          const { originErrors } = yield* today;
          expectForbidden(yield* call("/other/origin-errors", { date: originErrors }));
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
            // `PullZone.Read` is what the origin error API checks for.
            expect([...(before[0]?.Permissions ?? [])].sort()).toEqual([
              "pullzone.logs",
              "pullzone.read",
            ]);
            expect(before[0]?.Resources?.pullzone?.map((entry) => entry.Id)).toEqual([
              String(zoneId),
            ]);

            yield* deploy(Stack);

            // An unchanged redeploy issues no new key, and the grants still work.
            const after = yield* hostKeys;
            expect(after.map((key) => key.Id)).toEqual(before.map((key) => key.Id));
            const { originErrors } = yield* today;
            expectOk(yield* call("/logs/list"));
            expectOk(yield* call("/origin-errors", { date: originErrors }));
            expectForbidden(yield* call("/other/logs/list"));
          }),
        { timeout: 300_000 },
      );
    });
  },
);

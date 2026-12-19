import * as Bunny from "@alchemy.run/bunny";
import { describe, expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as Alchemy from "alchemy";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as Schedule from "effect/Schedule";
import ScriptingBindingsScript, { Target } from "./fixtures/bindings-script.ts";
import { getJsonUntil, tags } from "./fixtures/support.ts";

const { test, beforeAll, afterAll, deploy, destroy } = Test.make({
  providers: Bunny.providers(),
  state: Alchemy.localState(),
});

const Stack = Alchemy.Stack(
  "BunnyScriptingBindingsStack",
  { providers: Bunny.providers(), state: Alchemy.localState() },
  Effect.gen(function* () {
    const host = yield* ScriptingBindingsScript;
    const target = yield* Target;
    return { url: host.url.as<string>(), targetUrl: target.url.as<string>() };
  }),
);

const stack = beforeAll(deploy(Stack), { timeout: 300_000 });
afterAll.skipIf(!!process.env.NO_DESTROY)(destroy(Stack), { timeout: 300_000 });

type Body = { ok: boolean; result?: any; tag?: string; error?: string };

// A new `*.bunny.run` hostname takes a few seconds to serve: retry until the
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

/** The messages of the log entries a `/logs` call answered. */
const messages = (body: Body): string[] => (body.ok ? body.result : []);

/** Make the target log one line, and wait for `route` on the host to list it. */
const logged = (marker: string, params: Record<string, string> = {}) =>
  Effect.gen(function* () {
    const { targetUrl } = yield* stack;
    yield* getJsonUntil<{ marker: string }>(
      `${targetUrl}/?marker=${marker}`,
      (body) => body.marker === marker,
    );
    // An entry is readable a few seconds after it was written.
    return yield* call("/logs", params).pipe(
      Effect.repeat({
        schedule: Schedule.spaced("3 seconds"),
        until: (body) => !body.ok || messages(body).includes(`bindings-target ${marker}\n`),
        times: 10,
      }),
    );
  });

describe(
  "Edge Scripting bindings on a bunny.net Edge Script",
  { tags: [...tags, "provider:bunny:account"], sequential: true },
  () => {
    describe("GetStatistics", () => {
      test(
        "reads the bound script's statistics",
        Effect.gen(function* () {
          const body = yield* call("/statistics");
          expectOk(body);
          expect(Object.keys(body.result).sort()).toEqual([
            "AverageCpuTimeChart",
            "AverageCpuTimePerExecution",
            "RequestsServedChart",
            "TotalCpuTimeChart",
            "TotalCpuUsed",
            "TotalMonthlyCost",
            "TotalRequestsServed",
          ]);
          // The total is the chart's sum.
          expect(body.result.TotalRequestsServed).toEqual(
            Object.values<number>(body.result.RequestsServedChart).reduce((a, b) => a + b, 0),
          );
          // The last 30 days, one entry per day.
          expect(Object.keys(body.result.RequestsServedChart).length).toBeGreaterThanOrEqual(30);
        }),
        { timeout: 120_000 },
      );

      test(
        "reads one day in hourly groups",
        Effect.gen(function* () {
          const now = yield* DateTime.now;
          const body = yield* call("/statistics", {
            from: DateTime.formatIso(now.pipe(DateTime.subtract({ days: 1 }))),
            to: DateTime.formatIso(now),
            hourly: "",
          });
          expectOk(body);
          expect(Object.keys(body.result.RequestsServedChart).length).toBeGreaterThanOrEqual(24);
        }),
        { timeout: 120_000 },
      );

      test(
        "the host's scoped key cannot read the script's settings",
        Effect.gen(function* () {
          const body = yield* call("/account/script");
          expect(body.ok).toBe(false);
          expect(body.tag).toBe("Forbidden");
        }),
        { timeout: 120_000 },
      );
    });

    describe("ListLogs", () => {
      test(
        "lists what the bound script logged today",
        Effect.gen(function* () {
          const body = yield* logged("today");
          expectOk(body);
          expect(messages(body)).toContain("bindings-target today\n");
        }),
        { timeout: 120_000 },
      );

      test(
        "lists the logs of a given date",
        Effect.gen(function* () {
          const now = yield* DateTime.now;
          const date = DateTime.formatIsoDateUtc(now);
          const body = yield* logged("by-date", { date });
          expectOk(body);
          expect(messages(body)).toContain("bindings-target by-date\n");

          // Another day holds none of it.
          const earlier = DateTime.formatIsoDateUtc(now.pipe(DateTime.subtract({ days: 3 })));
          const before = yield* call("/logs", { date: earlier });
          expectOk(before);
          expect(before.result).toEqual([]);
        }),
        { timeout: 120_000 },
      );
    });
  },
);

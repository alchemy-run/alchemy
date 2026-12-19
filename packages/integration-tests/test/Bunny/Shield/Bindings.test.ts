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
import ShieldBindingsWorker, { Limit, OtherZone, Zone } from "./fixtures/worker.ts";

const providers = Layer.mergeAll(Bunny.providers(), Cloudflare.providers());

const { test, beforeAll, afterAll, deploy, destroy } = Test.make({
  providers,
  state: Alchemy.localState(),
});

const Stack = Alchemy.Stack(
  "BunnyShieldBindingsStack",
  { providers, state: Alchemy.localState() },
  Effect.gen(function* () {
    const worker = yield* ShieldBindingsWorker;
    const zone = yield* Zone;
    const limit = yield* Limit;
    const other = yield* OtherZone;
    return {
      url: worker.url.as<string>(),
      shieldZoneId: zone.shieldZoneId,
      rateLimitId: limit.rateLimitId,
      otherId: other.shieldZoneId,
    };
  }),
);

const stack = beforeAll(deploy(Stack), { timeout: 300_000 });
afterAll.skipIf(!!process.env.NO_DESTROY)(destroy(Stack), { timeout: 300_000 });

type Body = { ok: boolean; result?: any; tag?: string; error?: string };

// A fresh workers.dev URL takes a few seconds to serve: retry until the
// route answers JSON. A typed refusal (`ok: false`) is an answer too.
const call = (route: string, params: Record<string, string | number> = {}) =>
  Effect.gen(function* () {
    const { url } = yield* stack;
    const query = new URLSearchParams(
      Object.entries(params).map(([name, value]) => [name, String(value)]),
    ).toString();
    return yield* HttpClient.get(`${url}${route}?${query}`).pipe(
      Effect.timeout("30 seconds"),
      Effect.flatMap((response) => response.json),
      Effect.map((body) => body as Body),
      Effect.retry({ schedule: Schedule.spaced("3 seconds"), times: 10 }),
    );
  });

const expectOk = (body: Body) =>
  expect({ ok: body.ok, tag: body.tag, error: body.error }).toEqual({ ok: true });

const expectTag = (body: Body, tag: string) =>
  expect({ ok: body.ok, tag: body.tag }).toEqual({ ok: false, tag });

const DAY = 24 * 60 * 60 * 1000;

// Now, as the event log API writes a window and a day.
const now = Effect.sync(() => {
  const to = Date.now();
  const iso = (time: number) => new Date(time).toISOString().slice(0, 10);
  const [year = "", month = "", day = ""] = iso(to).split("-");
  return {
    to,
    hourAgo: to - 60 * 60 * 1000,
    today: iso(to),
    yesterday: iso(to - DAY),
    date: `${month}-${day}-${year}`,
    year: Number(year),
    month: Number(month),
  };
});

/** The days of a metrics chart: the last four weeks, keyed `dd-MM-yyyy`. */
const days = (chart: Record<string, unknown> | null | undefined) => Object.keys(chart ?? {});

describe(
  "Bunny.Shield bindings on a Cloudflare Worker",
  { tags: ["provider:bunny", "provider:bunny:shield", "provider:cloudflare", "live"] },
  () => {
    describe("ReadMetrics", () => {
      test(
        "reads the bound zone's overview, as totals and as time series",
        Effect.gen(function* () {
          const overview = yield* call("/metrics/overview");
          expectOk(overview);
          // No traffic went through the new zone: zeros, one entry per day.
          expect(overview.result.data.overview.wafTriggeredRules).toBe(0);
          expect(overview.result.data.waf.blockedRequests).toBe(0);
          expect(
            days(overview.result.data.overviewPastTwentyEightDays).length,
          ).toBeGreaterThanOrEqual(28);

          const { today, yesterday } = yield* now;
          const detailed = yield* call("/metrics/detailed", { start: yesterday, end: today });
          expectOk(detailed);
          // Resolution 1 is ten-minute steps: more than one point per day.
          const blocked = Object.keys(detailed.result.data.waf.metrics.blocked);
          expect(blocked.length).toBeGreaterThan(24);
          expect(blocked.some((time) => time.startsWith(yesterday))).toBe(true);
        }),
        { timeout: 120_000 },
      );

      test(
        "reads the zone's rate limit metrics, together and by rate limit",
        Effect.gen(function* () {
          const { rateLimitId } = yield* stack;
          const all = yield* call("/metrics/rate-limits");
          expectOk(all);
          expect(
            all.result.data.map((limit: { ratelimitId: number }) => limit.ratelimitId),
          ).toEqual([rateLimitId]);
          expect(all.result.data[0].overview.totalBreaches).toBe(0);

          const one = yield* call("/metrics/rate-limit");
          expectOk(one);
          expect(one.result.data.overview).toEqual({
            totalBreaches: 0,
            loggedBreaches: 0,
            challengedBreaches: 0,
            blockedBreaches: 0,
          });
          expect(
            days(one.result.data.ratelimitOverviewPastTwentyEightDays).length,
          ).toBeGreaterThanOrEqual(28);
        }),
        { timeout: 120_000 },
      );

      test(
        "reads WAF rule, bot detection, upload scanning and API Guardian metrics",
        Effect.gen(function* () {
          const rule = yield* call("/metrics/waf-rule", { rule: "942100" });
          expectOk(rule);
          expect(rule.result.data.totalTriggers).toBe(0);
          expect(days(rule.result.data.overviewPastTwentyEightDays).length).toBeGreaterThanOrEqual(
            28,
          );

          // Features the Basic plan lacks report zeros, not a plan error.
          const bots = yield* call("/metrics/bot-detection");
          expectOk(bots);
          expect(bots.result.data.totalChallengedRequests).toBe(0);

          const uploads = yield* call("/metrics/upload-scanning");
          expectOk(uploads);
          expect(uploads.result.data.totalFilesScanned).toBe(0);

          const guardian = yield* call("/metrics/api-guardian");
          expectOk(guardian);
          expect(guardian.result.data.totalRequestsInspected).toBe(0);

          const endpoint = yield* call("/metrics/api-guardian-endpoint");
          expectOk(endpoint);
          expect(endpoint.result.data.totalRequestsInspected).toBe(0);
        }),
        { timeout: 120_000 },
      );

      test(
        "reads a month's overages, and a month that is none fails with BadRequest",
        Effect.gen(function* () {
          const { shieldZoneId } = yield* stack;
          const { year, month } = yield* now;
          const overages = yield* call("/metrics/overages", { year, month });
          expectOk(overages);
          expect(overages.result).toMatchObject({
            shieldZoneId,
            year,
            month,
            totalOverage: 0,
            segments: [],
          });

          expectTag(yield* call("/metrics/overages", { year, month: 13 }), "BadRequest");
        }),
        { timeout: 120_000 },
      );

      test(
        "another Shield zone, and its rate limit, fail with Forbidden",
        Effect.gen(function* () {
          expectTag(yield* call("/other/metrics/overview"), "Forbidden");
          expectTag(yield* call("/other/metrics/rate-limit"), "Forbidden");
        }),
        { timeout: 120_000 },
      );
    });

    describe("ReadEventLogs", () => {
      test(
        "reads a day, searches, groups and exports a window",
        Effect.gen(function* () {
          const { date, hourAgo, to } = yield* now;
          // No request tripped a rule on the new zone: every read is empty.
          const day = yield* call("/events/day", { date });
          expectOk(day);
          expect(day.result).toMatchObject({ logs: [], hasMoreData: false });

          const found = yield* call("/events/search", { from: hourAgo, to });
          expectOk(found);
          expect(found.result).toMatchObject({ rows: [], total: 0 });

          const grouped = yield* call("/events/group", { from: hourAgo, to });
          expectOk(grouped);
          expect(grouped.result).toMatchObject({ groups: [], total: 0 });

          const csv = yield* call("/events/export", { from: hourAgo, to });
          expectOk(csv);
          // The header row alone.
          expect(csv.result.trim()).toBe(
            "timestamp,guid,key,feature,ruleId,action,method,country,asn,ip,url,ja4,ua,requestId",
          );
        }),
        { timeout: 120_000 },
      );

      test(
        "a window or a day outside the last 72 hours fails with InvalidEventLogsWindow",
        Effect.gen(function* () {
          const { to } = yield* now;
          expectTag(
            yield* call("/events/search", { from: to - 40 * DAY, to }),
            "InvalidEventLogsWindow",
          );
          expectTag(yield* call("/events/day", { date: "01-01-2025" }), "InvalidEventLogsWindow");
          // Written `yyyy-MM-dd` instead of `MM-dd-yyyy`.
          expectTag(yield* call("/events/day", { date: "2026-12-19" }), "InvalidEventLogsWindow");
        }),
        { timeout: 120_000 },
      );

      test(
        "an unknown filter field fails with BadRequest",
        Effect.gen(function* () {
          const { hourAgo, to } = yield* now;
          expectTag(
            yield* call("/events/search", { from: hourAgo, to, field: "nope" }),
            "BadRequest",
          );
        }),
        { timeout: 120_000 },
      );

      test(
        "another Shield zone fails with Forbidden",
        Effect.gen(function* () {
          const { hourAgo, to } = yield* now;
          expectTag(yield* call("/other/events/search", { from: hourAgo, to }), "Forbidden");
        }),
        { timeout: 120_000 },
      );
    });

    describe("ReadTriggeredRules", () => {
      test(
        "reads the bound zone's triggered rules",
        Effect.gen(function* () {
          const review = yield* call("/triggered-rules");
          expectOk(review);
          expect(review.result).toMatchObject({ triggeredRules: [], totalTriggeredRules: 0 });
        }),
        { timeout: 120_000 },
      );

      test(
        "another Shield zone fails with Forbidden",
        Effect.gen(function* () {
          expectTag(yield* call("/other/triggered-rules"), "Forbidden");
        }),
        { timeout: 120_000 },
      );
    });

    describe("GetRuleRecommendation", () => {
      test(
        "the Basic plan fails with AiRecommendationPlanRequired",
        Effect.gen(function* () {
          // The key is accepted: the refusal is the plan's, not a 403.
          expectTag(
            yield* call("/rule-recommendation", { rule: "942100" }),
            "AiRecommendationPlanRequired",
          );
        }),
        { timeout: 120_000 },
      );

      test(
        "another Shield zone fails with Forbidden",
        Effect.gen(function* () {
          expectTag(yield* call("/other/rule-recommendation", { rule: "942100" }), "Forbidden");
        }),
        { timeout: 120_000 },
      );
    });

    describe("BunnyBindings", () => {
      // `test.provider` supplies the bunny.net credentials for the key list.
      test.provider(
        "the host's key holds three permissions on one Shield zone and survives a redeploy",
        (_stack) =>
          Effect.gen(function* () {
            const { shieldZoneId } = yield* stack;
            // The keys limited to this stack's Shield zone: the host's one.
            const hostKeys = core.listScopedApiKeys.items({ page: 1, perPage: 1000 }).pipe(
              Stream.filter(
                (key) =>
                  key.Resources?.shield?.some((entry) => entry.Id === String(shieldZoneId)) ===
                  true,
              ),
              Stream.runCollect,
              Effect.map((keys) => [...keys]),
            );
            const before = yield* hostKeys;
            expect(before).toHaveLength(1);
            expect([...(before[0]?.Permissions ?? [])].sort()).toEqual([
              "shield.logs",
              "shield.read",
              "shield.statistics",
            ]);
            expect(before[0]?.Resources?.shield?.map((entry) => entry.Id)).toEqual([
              String(shieldZoneId),
            ]);

            yield* deploy(Stack);

            // An unchanged redeploy issues no new key, and the grants still work.
            const after = yield* hostKeys;
            expect(after.map((key) => key.Id)).toEqual(before.map((key) => key.Id));
            expectOk(yield* call("/metrics/overview"));
            expectOk(yield* call("/triggered-rules"));
            expectTag(yield* call("/other/metrics/overview"), "Forbidden");
          }),
        { timeout: 300_000 },
      );
    });
  },
);

import * as Bunny from "@alchemy.run/bunny";
import * as Cloudflare from "@alchemy.run/cloudflare";
import * as shield from "@distilled.cloud/bunny/shield";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import { HttpServerRequest } from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";

/** The Shield zone every binding is bound to, on the free Basic plan. */
export const Zone = Effect.gen(function* () {
  const cdn = yield* Bunny.CDN.PullZone("ShieldBindingsSite", {
    originUrl: "https://example.com",
  });
  return yield* Bunny.Shield.Zone("ShieldBindingsZone", { pullZoneId: cdn.pullZoneId });
});

/** A rate limit of the bound zone, so the zone has rate limit metrics. */
export const Limit = Effect.gen(function* () {
  const zone = yield* Zone;
  return yield* Bunny.Shield.RateLimit("ShieldBindingsLimit", {
    shieldZoneId: zone.shieldZoneId,
    conditions: [{ variable: "requestUri", operator: "beginsWith", value: "/login" }],
    requestCount: 10,
    timeframe: 10,
    blockTime: 30,
  });
});

/** A second Shield zone, which the host's key must not reach. */
export const OtherZone = Effect.gen(function* () {
  const cdn = yield* Bunny.CDN.PullZone("ShieldBindingsOtherSite", {
    originUrl: "https://example.com",
  });
  return yield* Bunny.Shield.Zone("ShieldBindingsOtherZone", { pullZoneId: cdn.pullZoneId });
});

/** A rate limit of the second zone: its metrics are addressed by its id alone. */
export const OtherLimit = Effect.gen(function* () {
  const zone = yield* OtherZone;
  return yield* Bunny.Shield.RateLimit("ShieldBindingsOtherLimit", {
    shieldZoneId: zone.shieldZoneId,
    conditions: [{ variable: "requestUri", operator: "beginsWith", value: "/login" }],
    requestCount: 10,
    timeframe: 10,
    blockTime: 30,
  });
});

/**
 * A Cloudflare Worker using every `Bunny.Shield` binding on one Shield zone.
 * One route per operation; each answers `{ ok, result }` or
 * `{ ok, tag, error }` so the test sees the typed error a failure carries.
 * The `/other/*` routes call the same operations with the host's key on the
 * second zone.
 */
export default class ShieldBindingsWorker extends Cloudflare.Worker<ShieldBindingsWorker>()(
  "BunnyShieldBindingsWorker",
  { main: import.meta.url, compatibility: { flags: ["nodejs_compat"] } },
  Effect.gen(function* () {
    const zone = yield* Zone;
    const limit = yield* Limit;
    const other = yield* OtherZone;
    const otherLimit = yield* OtherLimit;

    const metrics = yield* Bunny.Shield.ReadMetrics(zone);
    const events = yield* Bunny.Shield.ReadEventLogs(zone);
    const readTriggeredRules = yield* Bunny.Shield.ReadTriggeredRules(zone);
    const getRuleRecommendation = yield* Bunny.Shield.GetRuleRecommendation(zone);

    // The same operations with the host's key and no injected zone.
    const rawOverview = yield* Bunny.BunnyBindings.withCredentials(
      shield.getShieldZoneMetricsOverview,
    );
    const rawSearch = yield* Bunny.BunnyBindings.withCredentials(shield.searchEventLogs);
    const rawTriggered = yield* Bunny.BunnyBindings.withCredentials(shield.getTriggeredWAFRules);
    const rawRecommendation = yield* Bunny.BunnyBindings.withCredentials(
      shield.getTriggeredRuleAIRecommendation,
    );

    const limitId = yield* limit.rateLimitId;
    const otherId = yield* other.shieldZoneId;
    const otherLimitId = yield* otherLimit.rateLimitId;

    const respond = <A, E extends { readonly _tag: string }>(
      effect: Effect.Effect<A, E, RuntimeContext>,
    ) =>
      effect.pipe(
        Effect.flatMap((result) => HttpServerResponse.json({ ok: true, result })),
        Effect.catch((error) =>
          HttpServerResponse.json({ ok: false, tag: error._tag, error: String(error) }),
        ),
        Effect.catchCause((cause) =>
          HttpServerResponse.json(
            { ok: false, tag: "Defect", error: Cause.pretty(cause) },
            { status: 500 },
          ),
        ),
      );

    return {
      fetch: Effect.gen(function* () {
        const request = yield* HttpServerRequest;
        const url = new URL(request.url, "http://worker");
        const param = (name: string) => url.searchParams.get(name) ?? "";
        const from = Number(param("from"));
        const to = Number(param("to"));
        switch (url.pathname) {
          case "/metrics/overview":
            return yield* respond(metrics.getOverview());
          case "/metrics/detailed":
            return yield* respond(
              metrics.getDetailedOverview({
                StartDate: param("start"),
                EndDate: param("end"),
                Resolution: 1,
              }),
            );
          case "/metrics/rate-limits":
            return yield* respond(metrics.getRateLimitMetrics());
          case "/metrics/rate-limit":
            return yield* respond(
              Effect.flatMap(limitId, (id) => metrics.getRateLimitMetricsById(id)),
            );
          case "/metrics/waf-rule":
            return yield* respond(metrics.getWafRuleMetrics(param("rule")));
          case "/metrics/bot-detection":
            return yield* respond(metrics.getBotDetectionMetrics());
          case "/metrics/upload-scanning":
            return yield* respond(metrics.getUploadScanningMetrics());
          case "/metrics/api-guardian":
            return yield* respond(metrics.getApiGuardianMetrics());
          case "/metrics/api-guardian-endpoint":
            return yield* respond(metrics.getApiGuardianEndpointMetrics(1));
          case "/metrics/overages":
            return yield* respond(
              metrics.getMonthlyOverages({
                year: Number(param("year")),
                month: Number(param("month")),
              }),
            );
          case "/events/day":
            return yield* respond(events.getEventLogs({ date: param("date") }));
          case "/events/search":
            return yield* respond(
              events.searchEventLogs({
                from,
                to,
                filters: [{ field: param("field") || "action", op: "eq", value: ["block"] }],
              }),
            );
          case "/events/group":
            return yield* respond(events.searchEventLogs({ from, to, groupBy: ["country"] }));
          case "/events/export":
            return yield* respond(
              Effect.flatMap(events.exportEventLogs({ from, to }), (csv) =>
                Stream.mkString(Stream.decodeText(csv.body)),
              ),
            );
          case "/triggered-rules":
            return yield* respond(readTriggeredRules());
          case "/rule-recommendation":
            return yield* respond(getRuleRecommendation(param("rule")));
          case "/other/metrics/overview":
            return yield* respond(
              Effect.flatMap(otherId, (shieldZoneId) => rawOverview({ shieldZoneId })),
            );
          case "/other/metrics/rate-limit":
            // Through the binding itself: only the key's scope stops it.
            return yield* respond(
              Effect.flatMap(otherLimitId, (id) => metrics.getRateLimitMetricsById(id)),
            );
          case "/other/events/search":
            return yield* respond(
              Effect.flatMap(otherId, (shieldZoneId) => rawSearch({ shieldZoneId, from, to })),
            );
          case "/other/triggered-rules":
            return yield* respond(
              Effect.flatMap(otherId, (shieldZoneId) => rawTriggered({ shieldZoneId })),
            );
          case "/other/rule-recommendation":
            return yield* respond(
              Effect.flatMap(otherId, (shieldZoneId) =>
                rawRecommendation({ shieldZoneId, ruleId: param("rule") }),
              ),
            );
          default:
            return HttpServerResponse.text("ok");
        }
      }),
    };
  }).pipe(
    Effect.provide(
      Layer.mergeAll(
        Bunny.Shield.ReadMetricsHttp,
        Bunny.Shield.ReadEventLogsHttp,
        Bunny.Shield.ReadTriggeredRulesHttp,
        Bunny.Shield.GetRuleRecommendationHttp,
      ),
    ),
  ),
) {}

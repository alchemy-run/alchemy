import * as Bunny from "@alchemy.run/bunny";
import * as Cloudflare from "@alchemy.run/cloudflare";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import { HttpServerRequest } from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import { advancedZone } from "./advanced-zone.ts";

/** One endpoint, so API Guardian has endpoint metrics to read. */
export const openApiSpec = `openapi: 3.0.3
info:
  title: Orders
  version: "1.0.0"
paths:
  /orders:
    post:
      requestBody:
        required: true
        content:
          application/json:
            schema:
              type: object
              required: [sku]
              properties:
                sku:
                  type: string
      responses:
        "201":
          description: Created
`;

/** An Advanced zone of the stack, recording what API Guardian sees. */
export const Zone = advancedZone({
  apiGuardian: { enabled: true, executionMode: "log", openApiSpec },
});

/**
 * A Cloudflare Worker reading the stack's Advanced zone through the
 * `Bunny.Shield` bindings: what the Basic plan refuses (the recommendation)
 * or can only answer empty. One route per read; each answers
 * `{ ok, result }` or `{ ok, tag, error }`.
 */
export default class ShieldAdvancedWorker extends Cloudflare.Worker<ShieldAdvancedWorker>()(
  "BunnyShieldAdvancedWorker",
  { main: import.meta.url, compatibility: { flags: ["nodejs_compat"] } },
  Effect.gen(function* () {
    const zone = yield* Zone;

    const metrics = yield* Bunny.Shield.ReadMetrics(zone);
    const events = yield* Bunny.Shield.ReadEventLogs(zone);
    const readTriggeredRules = yield* Bunny.Shield.ReadTriggeredRules(zone);
    const getRuleRecommendation = yield* Bunny.Shield.GetRuleRecommendation(zone);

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
          case "/triggered-rules":
            return yield* respond(readTriggeredRules());
          case "/rule-recommendation":
            return yield* respond(getRuleRecommendation(param("rule")));
          case "/events/day":
            return yield* respond(events.getEventLogs({ date: param("date") }));
          case "/events/search":
            return yield* respond(events.searchEventLogs({ from, to }));
          case "/events/group":
            return yield* respond(events.searchEventLogs({ from, to, groupBy: ["ruleId"] }));
          case "/events/export":
            return yield* respond(
              Effect.flatMap(events.exportEventLogs({ from, to }), (csv) =>
                Stream.mkString(Stream.decodeText(csv.body)),
              ),
            );
          case "/metrics/waf-rule":
            return yield* respond(metrics.getWafRuleMetrics(param("rule")));
          case "/metrics/api-guardian-endpoint":
            return yield* respond(metrics.getApiGuardianEndpointMetrics(Number(param("endpoint"))));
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

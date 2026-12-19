import * as shield from "@distilled.cloud/bunny/shield";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as BunnyBindings from "../BunnyBindings.ts";
import { GetRuleRecommendation } from "./GetRuleRecommendation.ts";
import { makeHttpShieldZoneBinding } from "./ZoneHttp.ts";

/**
 * Runtime layer for {@link GetRuleRecommendation} over
 * `GET /shield/waf/rules/review-triggered/ai-recommendation/{shieldZoneId}/{ruleId}`.
 * The host's scoped API key holds `Shield.Read` on the bound zone:
 * `Shield.Statistics`, `Shield.Logs` and `Shield.Update` are each refused
 * with 403 (verified live 2026-12-19).
 *
 * @layer
 * @provides Bunny.Shield.GetRuleRecommendation
 * @product Shield
 */
export const GetRuleRecommendationHttp = Layer.effect(
  GetRuleRecommendation,
  makeHttpShieldZoneBinding({
    operations: BunnyBindings.withCredentials(shield.getTriggeredRuleAIRecommendation),
    permission: "Shield.Read",
    bind: (bind, zone) => bind`Bunny.Shield.GetRuleRecommendation(${zone})`,
    makeClient: (recommendation, shieldZoneId) => (ruleId) =>
      Effect.flatMap(shieldZoneId, (shieldZoneId) => recommendation({ shieldZoneId, ruleId })),
  }),
);

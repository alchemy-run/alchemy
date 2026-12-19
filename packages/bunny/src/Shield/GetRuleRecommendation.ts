import type {
  GetTriggeredRuleAIRecommendationError,
  TriggeredRuleRecommendationResponse,
} from "@distilled.cloud/bunny/shield";
import * as Binding from "alchemy/Binding";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import type * as Effect from "effect/Effect";
import type { Zone } from "./Zone.ts";

/**
 * Binding that lets runtime code ask bunny.net for its AI recommendation on
 * a WAF rule one Shield zone triggered in learning mode: whether to enforce
 * the rule, log it or disable it, with the reasoning.
 *
 * It needs the Advanced Shield plan or higher: on the free Basic plan the
 * call fails with `AiRecommendationPlanRequired`. A rule the zone did not
 * trigger (see `Bunny.Shield.ReadTriggeredRules`) has no recommendation and
 * fails with `TriggeredRuleNotFound`. The host's scoped API key
 * gets `Shield.Read` on the bound zone, the only permission bunny.net
 * accepts for this call, so the key can also read that zone's configuration
 * (and no other zone's). Works on any host. Provide
 * {@link GetRuleRecommendationHttp} on the host.
 *
 * ### Asking for a recommendation
 * **Example:** Recommend what to do with a rule from a Cloudflare Worker
 * ```typescript
 * import * as Bunny from "@alchemy.run/bunny";
 * import * as Cloudflare from "@alchemy.run/cloudflare";
 * import * as Effect from "effect/Effect";
 * import * as HttpServerResponse from "effect/http/HttpServerResponse";
 *
 * export const Shield = Effect.gen(function* () {
 *   const cdn = yield* Bunny.CDN.PullZone("Site", { originUrl: "https://example.com" });
 *   return yield* Bunny.Shield.Zone("Shield", { pullZoneId: cdn.pullZoneId, plan: "advanced" });
 * });
 *
 * export default class Review extends Cloudflare.Worker<Review>()(
 *   "Review",
 *   { main: import.meta.url },
 *   Effect.gen(function* () {
 *     const shield = yield* Shield;
 *     const getRuleRecommendation = yield* Bunny.Shield.GetRuleRecommendation(shield);
 *     return {
 *       fetch: Effect.gen(function* () {
 *         const answer = yield* getRuleRecommendation("942100").pipe(
 *           Effect.map((response) => response.recommendation ?? "no recommendation"),
 *           Effect.catchTag("AiRecommendationPlanRequired", () =>
 *             Effect.succeed("recommendations need the Advanced plan"),
 *           ),
 *           Effect.catchTag("TriggeredRuleNotFound", () =>
 *             Effect.succeed("the rule did not trigger on this zone"),
 *           ),
 *         );
 *         return HttpServerResponse.text(answer);
 *       }).pipe(Effect.orDie),
 *     };
 *   }).pipe(Effect.provide(Bunny.Shield.GetRuleRecommendationHttp)),
 * ) {}
 * ```
 *
 * @binding
 * @product Shield
 */
export interface GetRuleRecommendation extends Binding.Service<
  GetRuleRecommendation,
  "Bunny.Shield.GetRuleRecommendation",
  (
    zone: Zone,
  ) => Effect.Effect<
    (
      ruleId: string,
    ) => Effect.Effect<
      TriggeredRuleRecommendationResponse,
      GetTriggeredRuleAIRecommendationError,
      RuntimeContext
    >
  >
> {}

export const GetRuleRecommendation = Binding.Service<GetRuleRecommendation>(
  "Bunny.Shield.GetRuleRecommendation",
);

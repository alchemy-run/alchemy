import type {
  GetTriggeredRulesResponse,
  GetTriggeredWAFRulesError,
} from "@distilled.cloud/bunny/shield";
import * as Binding from "alchemy/Binding";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import type * as Effect from "effect/Effect";
import type { Zone } from "./Zone.ts";

/**
 * Binding that lets runtime code review the WAF rules one bunny.net Shield
 * zone triggered: each rule with how many requests hit it, the URLs it fired
 * on most, and the logged requests. It is what the dashboard's "review
 * triggered rules" shows while a zone is in learning mode, to decide which
 * rules to enforce, log or disable.
 *
 * The host's scoped API key gets `Shield.Logs` on the bound zone and nothing
 * else. Changing how a rule is enforced is the zone's `waf.disabledRules`
 * and `waf.logOnlyRules` props, not a runtime call. Works on any host.
 * Provide {@link ReadTriggeredRulesHttp} on the host.
 *
 * ### Reviewing triggered rules
 * **Example:** List the rules that fired from a Cloudflare Worker
 * ```typescript
 * import * as Bunny from "@alchemy.run/bunny";
 * import * as Cloudflare from "@alchemy.run/cloudflare";
 * import * as Effect from "effect/Effect";
 * import * as HttpServerResponse from "effect/http/HttpServerResponse";
 *
 * export const Shield = Effect.gen(function* () {
 *   const cdn = yield* Bunny.CDN.PullZone("Site", { originUrl: "https://example.com" });
 *   return yield* Bunny.Shield.Zone("Shield", { pullZoneId: cdn.pullZoneId });
 * });
 *
 * export default class Review extends Cloudflare.Worker<Review>()(
 *   "Review",
 *   { main: import.meta.url },
 *   Effect.gen(function* () {
 *     const shield = yield* Shield;
 *     const readTriggeredRules = yield* Bunny.Shield.ReadTriggeredRules(shield);
 *     return {
 *       fetch: Effect.gen(function* () {
 *         const review = yield* readTriggeredRules();
 *         return yield* HttpServerResponse.json(
 *           (review.triggeredRules ?? []).map((rule) => ({
 *             id: rule.ruleId,
 *             description: rule.ruleDescription,
 *             requests: rule.totalTriggeredRequests,
 *           })),
 *         );
 *       }).pipe(Effect.orDie),
 *     };
 *   }).pipe(Effect.provide(Bunny.Shield.ReadTriggeredRulesHttp)),
 * ) {}
 * ```
 *
 * @binding
 * @product Shield
 */
export interface ReadTriggeredRules extends Binding.Service<
  ReadTriggeredRules,
  "Bunny.Shield.ReadTriggeredRules",
  (
    zone: Zone,
  ) => Effect.Effect<
    () => Effect.Effect<GetTriggeredRulesResponse, GetTriggeredWAFRulesError, RuntimeContext>
  >
> {}

export const ReadTriggeredRules = Binding.Service<ReadTriggeredRules>(
  "Bunny.Shield.ReadTriggeredRules",
);

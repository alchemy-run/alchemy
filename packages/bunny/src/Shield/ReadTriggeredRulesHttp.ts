import * as shield from "@distilled.cloud/bunny/shield";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as BunnyBindings from "../BunnyBindings.ts";
import { ReadTriggeredRules } from "./ReadTriggeredRules.ts";
import { makeHttpShieldZoneBinding } from "./ZoneHttp.ts";

/**
 * Runtime layer for {@link ReadTriggeredRules} over
 * `GET /shield/waf/rules/review-triggered/{shieldZoneId}`. The host's scoped
 * API key holds `Shield.Logs` on the bound zone.
 *
 * @layer
 * @provides Bunny.Shield.ReadTriggeredRules
 * @product Shield
 */
export const ReadTriggeredRulesHttp = Layer.effect(
  ReadTriggeredRules,
  makeHttpShieldZoneBinding({
    operations: BunnyBindings.withCredentials(shield.getTriggeredWAFRules),
    permission: "Shield.Logs",
    bind: (bind, zone) => bind`Bunny.Shield.ReadTriggeredRules(${zone})`,
    makeClient: (triggeredRules, shieldZoneId) => () =>
      Effect.flatMap(shieldZoneId, (shieldZoneId) => triggeredRules({ shieldZoneId })),
  }),
);

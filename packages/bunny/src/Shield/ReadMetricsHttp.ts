import * as shield from "@distilled.cloud/bunny/shield";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as BunnyBindings from "../BunnyBindings.ts";
import { ReadMetrics } from "./ReadMetrics.ts";
import { makeHttpShieldZoneBinding } from "./ZoneHttp.ts";

/**
 * Runtime layer for {@link ReadMetrics} over the Shield API's
 * `/shield/metrics/*`. The host's scoped API key holds `Shield.Statistics`
 * on the bound zone.
 *
 * @layer
 * @provides Bunny.Shield.ReadMetrics
 * @product Shield
 */
export const ReadMetricsHttp = Layer.effect(
  ReadMetrics,
  makeHttpShieldZoneBinding({
    operations: Effect.all({
      overview: BunnyBindings.withCredentials(shield.getShieldZoneMetricsOverview),
      detailed: BunnyBindings.withCredentials(shield.getShieldZoneDetailedMetricsOverview),
      rateLimits: BunnyBindings.withCredentials(shield.getShieldZoneRateLimitMetrics),
      rateLimit: BunnyBindings.withCredentials(shield.getRateLimitMetrics),
      wafRule: BunnyBindings.withCredentials(shield.getWAFRuleMetrics),
      botDetection: BunnyBindings.withCredentials(shield.getShieldZoneBotDetectionMetrics),
      uploadScanning: BunnyBindings.withCredentials(shield.getShieldZoneUploadScanningMetrics),
      apiGuardian: BunnyBindings.withCredentials(shield.getShieldZoneAPIGuardianMetrics),
      apiGuardianEndpoint: BunnyBindings.withCredentials(shield.getAPIGuardianEndpointMetrics),
      overages: BunnyBindings.withCredentials(shield.getShieldZoneMonthlyOverages),
    }),
    permission: "Shield.Statistics",
    bind: (bind, zone) => bind`Bunny.Shield.ReadMetrics(${zone})`,
    makeClient: (operations, shieldZoneId) => ({
      getOverview: () =>
        Effect.flatMap(shieldZoneId, (shieldZoneId) => operations.overview({ shieldZoneId })),
      getDetailedOverview: (request) =>
        Effect.flatMap(shieldZoneId, (shieldZoneId) =>
          operations.detailed({ ...request, shieldZoneId }),
        ),
      getRateLimitMetrics: () =>
        Effect.flatMap(shieldZoneId, (shieldZoneId) => operations.rateLimits({ shieldZoneId })),
      // Addressed by the rate limit's id alone: the key's scope keeps it to the zone.
      getRateLimitMetricsById: (rateLimitId) => operations.rateLimit({ id: rateLimitId }),
      getWafRuleMetrics: (ruleId) =>
        Effect.flatMap(shieldZoneId, (shieldZoneId) =>
          operations.wafRule({ shieldZoneId, ruleId }),
        ),
      getBotDetectionMetrics: () =>
        Effect.flatMap(shieldZoneId, (shieldZoneId) => operations.botDetection({ shieldZoneId })),
      getUploadScanningMetrics: () =>
        Effect.flatMap(shieldZoneId, (shieldZoneId) => operations.uploadScanning({ shieldZoneId })),
      getApiGuardianMetrics: () =>
        Effect.flatMap(shieldZoneId, (shieldZoneId) => operations.apiGuardian({ shieldZoneId })),
      getApiGuardianEndpointMetrics: (endpointId) =>
        Effect.flatMap(shieldZoneId, (shieldZoneId) =>
          operations.apiGuardianEndpoint({ shieldZoneId, endpointId }),
        ),
      getMonthlyOverages: (request) =>
        Effect.flatMap(shieldZoneId, (shieldZoneId) =>
          operations.overages({ ...request, shieldZoneId }),
        ),
    }),
  }),
);

import * as core from "@distilled.cloud/bunny/core";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as BunnyBindings from "../BunnyBindings.ts";
import { makeScopedKeyBinding } from "../internal/ScopedKeyBinding.ts";
import { ReadStatistics } from "./ReadStatistics.ts";
import type { StorageZone } from "./StorageZone.ts";

/**
 * Runtime layer for {@link ReadStatistics} over
 * `GET /storagezone/{id}/statistics` and `/statistics/egress`. The host's
 * scoped API key holds `StorageZone.Statistics` on the bound zone.
 *
 * @layer
 * @provides Bunny.Storage.ReadStatistics
 * @product Edge Storage
 */
export const ReadStatisticsHttp = Layer.effect(
  ReadStatistics,
  makeScopedKeyBinding({
    operations: Effect.all({
      statistics: BunnyBindings.withCredentials(core.getStorageZoneStatistics),
      egress: BunnyBindings.withCredentials(core.getStorageZoneEgressStatistics),
    }),
    id: (zone: StorageZone) => zone.storageZoneId,
    grant: (zone) => ({
      permissions: ["StorageZone.Statistics"],
      resources: { storagezone: [zone.storageZoneId] },
    }),
    bind: (bind, zone) => bind`Bunny.Storage.ReadStatistics(${zone})`,
    makeClient: (operations, storageZoneId) => ({
      getStatistics: (request) =>
        Effect.flatMap(storageZoneId, (id) => operations.statistics({ ...request, id })),
      getEgressStatistics: (request) =>
        Effect.flatMap(storageZoneId, (id) => operations.egress({ ...request, id })),
    }),
  }),
);

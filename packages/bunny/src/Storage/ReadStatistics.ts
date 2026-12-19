import type {
  GetStorageZoneEgressStatisticsError,
  GetStorageZoneEgressStatisticsRequest,
  GetStorageZoneStatisticsError,
  GetStorageZoneStatisticsRequest,
  StorageZoneEgressStatisticsModel,
  StorageZoneStatisticsModel,
} from "@distilled.cloud/bunny/core";
import * as Binding from "alchemy/Binding";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import type * as Effect from "effect/Effect";
import type { StorageZone } from "./StorageZone.ts";

/**
 * Binding that lets runtime code read the usage of one bunny.net Edge
 * Storage zone: bytes stored and files held per day, and bytes downloaded
 * from it over HTTP, S3, FTP and SFTP.
 *
 * These are reads of the account API, which refuses a zone's passwords. So
 * unlike `ReadZone` and `WriteZone`, the host gets a scoped API key with
 * `StorageZone.Statistics` on the bound zone and nothing else: the key can't
 * read the zone's settings, its passwords or its files. Works on any host.
 * Provide {@link ReadStatisticsHttp} on the host.
 *
 * ### Reading usage
 * **Example:** Report stored bytes from a bunny.net Edge Script
 * ```typescript
 * import * as Bunny from "@alchemy.run/bunny";
 * import * as Effect from "effect/Effect";
 * import * as HttpServerResponse from "effect/http/HttpServerResponse";
 *
 * export const Assets = Bunny.Storage.StorageZone("Assets", {});
 *
 * export default class Usage extends Bunny.Scripting.EdgeScript<Usage>()(
 *   "Usage",
 *   { main: import.meta.url },
 *   Effect.gen(function* () {
 *     const assets = yield* Assets;
 *     const statistics = yield* Bunny.Storage.ReadStatistics(assets);
 *     return {
 *       fetch: Effect.gen(function* () {
 *         // One point per day, the last 30 days by default.
 *         const stats = yield* statistics.getStatistics();
 *         return yield* HttpServerResponse.json({
 *           storageUsed: stats.StorageUsedChart,
 *           fileCount: stats.FileCountChart,
 *         });
 *       }).pipe(Effect.orDie),
 *     };
 *   }).pipe(Effect.provide(Bunny.Storage.ReadStatisticsHttp)),
 * ) {}
 * ```
 *
 * **Example:** One day of downloads, hour by hour
 * ```typescript
 * const egress = yield* statistics.getEgressStatistics({
 *   dateFrom: "2026-12-18",
 *   dateTo: "2026-12-19",
 *   hourly: true,
 * });
 * // egress.HttpEgressChart, egress.S3EgressChart: { "2026-12-18T00:00:00Z": 0, ... }
 * ```
 *
 * @binding
 * @product Edge Storage
 */
export interface ReadStatistics extends Binding.Service<
  ReadStatistics,
  "Bunny.Storage.ReadStatistics",
  (zone: StorageZone) => Effect.Effect<ReadStatisticsClient>
> {}

export const ReadStatistics = Binding.Service<ReadStatistics>("Bunny.Storage.ReadStatistics");

/** Usage reads on the bound storage zone. */
export interface ReadStatisticsClient {
  /** Bytes stored and files held per day over a date range (the last 30 days when omitted). */
  getStatistics(
    request?: Omit<GetStorageZoneStatisticsRequest, "id">,
  ): Effect.Effect<StorageZoneStatisticsModel, GetStorageZoneStatisticsError, RuntimeContext>;
  /**
   * Bytes downloaded from the zone, by protocol, over a date range (the
   * last 30 days when omitted), per day or `hourly`.
   */
  getEgressStatistics(
    request?: Omit<GetStorageZoneEgressStatisticsRequest, "id">,
  ): Effect.Effect<
    StorageZoneEgressStatisticsModel,
    GetStorageZoneEgressStatisticsError,
    RuntimeContext
  >;
}

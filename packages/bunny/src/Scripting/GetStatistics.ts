import type {
  EdgeScriptStatisticsModel,
  GetEdgeScriptStatisticsError,
  GetEdgeScriptStatisticsRequest,
} from "@distilled.cloud/bunny/scripting";
import * as Binding from "alchemy/Binding";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import type * as Effect from "effect/Effect";
import type { EdgeScript } from "./EdgeScript.ts";

/**
 * Binding that lets runtime code read the statistics of one bunny.net Edge
 * Script: requests served, CPU time used and its monthly cost, as totals and
 * as charts keyed by time.
 *
 * The request takes a date range (the last 30 days when omitted) and
 * `hourly`; the script is the bound one. The host's scoped API key gets
 * `EdgeScript.Statistics` on the bound script and nothing else. Works on any
 * host. Provide {@link GetStatisticsHttp} on the host.
 *
 * Bind another script, not the host itself: a script that binds itself
 * never finishes planning (checked 2026-12-19).
 *
 * ### Reading a script's statistics
 * **Example:** Report another script's last 30 days from an Edge Script
 * ```typescript
 * import * as Bunny from "@alchemy.run/bunny";
 * import * as Effect from "effect/Effect";
 * import * as HttpServerResponse from "effect/http/HttpServerResponse";
 *
 * export const Api = Bunny.Scripting.EdgeScript("Api", { main: "./src/api.ts" });
 *
 * export default class Dashboard extends Bunny.Scripting.EdgeScript<Dashboard>()(
 *   "Dashboard",
 *   { main: import.meta.url },
 *   Effect.gen(function* () {
 *     const api = yield* Api;
 *     const getStatistics = yield* Bunny.Scripting.GetStatistics(api);
 *     return {
 *       fetch: Effect.gen(function* () {
 *         const stats = yield* getStatistics();
 *         return yield* HttpServerResponse.json({
 *           requests: stats.TotalRequestsServed,
 *           cpu: stats.TotalCpuUsed,
 *           cost: stats.TotalMonthlyCost,
 *         });
 *       }).pipe(Effect.orDie),
 *     };
 *   }).pipe(Effect.provide(Bunny.Scripting.GetStatisticsHttp)),
 * ) {}
 * ```
 *
 * **Example:** Hourly charts for one day
 * ```typescript
 * const day = yield* getStatistics({
 *   dateFrom: "2026-12-18",
 *   dateTo: "2026-12-19",
 *   hourly: true,
 * });
 * // day.RequestsServedChart: { "2026-12-18T00:00:00Z": 0, ... }
 * ```
 *
 * @binding
 * @product Edge Scripting
 */
export interface GetStatistics extends Binding.Service<
  GetStatistics,
  "Bunny.Scripting.GetStatistics",
  (
    script: EdgeScript,
  ) => Effect.Effect<
    (
      request?: Omit<GetEdgeScriptStatisticsRequest, "id">,
    ) => Effect.Effect<EdgeScriptStatisticsModel, GetEdgeScriptStatisticsError, RuntimeContext>
  >
> {}

export const GetStatistics = Binding.Service<GetStatistics>("Bunny.Scripting.GetStatistics");

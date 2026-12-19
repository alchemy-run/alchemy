import type {
  EventLogsSearchResponse,
  ExportEventLogsError,
  ExportEventLogsRequest,
  ExportEventLogsResponse,
  GetEventLogsError,
  GetEventLogsRequest,
  SearchEventLogsError,
  SearchEventLogsRequest,
  WafLoggingResponse,
} from "@distilled.cloud/bunny/shield";
import * as Binding from "alchemy/Binding";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import type * as Effect from "effect/Effect";
import type { Zone } from "./Zone.ts";

/**
 * Binding that lets runtime code read the event log of one bunny.net Shield
 * zone: every request the WAF, a rate limit, an access list, bot detection
 * or upload scanning logged, challenged or blocked.
 *
 * bunny.net keeps the last 72 hours; a window outside them fails with
 * `InvalidEventLogsWindow`. The host's scoped API key gets `Shield.Logs` on
 * the bound zone and nothing else: it can't read the zone's configuration
 * or its metrics. Works on any host. Provide {@link ReadEventLogsHttp} on
 * the host.
 *
 * ### Searching the event log
 * **Example:** The last hour's blocked requests from a Cloudflare Worker
 * ```typescript
 * import * as Bunny from "@alchemy.run/bunny";
 * import * as Cloudflare from "@alchemy.run/cloudflare";
 * import * as Clock from "effect/Clock";
 * import * as Effect from "effect/Effect";
 * import * as HttpServerResponse from "effect/http/HttpServerResponse";
 *
 * export const Shield = Effect.gen(function* () {
 *   const cdn = yield* Bunny.CDN.PullZone("Site", { originUrl: "https://example.com" });
 *   return yield* Bunny.Shield.Zone("Shield", { pullZoneId: cdn.pullZoneId });
 * });
 *
 * export default class Monitor extends Cloudflare.Worker<Monitor>()(
 *   "Monitor",
 *   { main: import.meta.url },
 *   Effect.gen(function* () {
 *     const shield = yield* Shield;
 *     const events = yield* Bunny.Shield.ReadEventLogs(shield);
 *     return {
 *       fetch: Effect.gen(function* () {
 *         const now = yield* Clock.currentTimeMillis;
 *         // `from` and `to` are epoch milliseconds.
 *         const found = yield* events.searchEventLogs({
 *           from: now - 60 * 60 * 1000,
 *           to: now,
 *           filters: [{ field: "action", op: "eq", value: ["block"] }],
 *           pageSize: 50,
 *         });
 *         return yield* HttpServerResponse.json({ total: found.total, rows: found.rows ?? [] });
 *       }).pipe(Effect.orDie),
 *     };
 *   }).pipe(Effect.provide(Bunny.Shield.ReadEventLogsHttp)),
 * ) {}
 * ```
 *
 * **Example:** Count events per country
 * ```typescript
 * const byCountry = yield* events.searchEventLogs({
 *   from: now - 24 * 60 * 60 * 1000,
 *   to: now,
 *   groupBy: ["country"],
 * });
 * // byCountry.groups: one entry per country with its count
 * ```
 *
 * ### Reading a day
 * **Example:** Page through one day's events
 * ```typescript
 * // `date` is written `MM-dd-yyyy`.
 * const first = yield* events.getEventLogs({ date: "12-19-2026" });
 * const next = first.hasMoreData
 *   ? yield* events.getEventLogs({
 *       date: "12-19-2026",
 *       continuationToken: first.continuationToken ?? undefined,
 *     })
 *   : undefined;
 * ```
 *
 * ### Exporting
 * **Example:** Stream a window as CSV to the caller
 * ```typescript
 * const csv = yield* events.exportEventLogs({ from: now - 60 * 60 * 1000, to: now });
 * return HttpServerResponse.stream(csv.body, { contentType: "text/csv" });
 * ```
 *
 * @binding
 * @product Shield
 */
export interface ReadEventLogs extends Binding.Service<
  ReadEventLogs,
  "Bunny.Shield.ReadEventLogs",
  (zone: Zone) => Effect.Effect<ReadEventLogsClient>
> {}

export const ReadEventLogs = Binding.Service<ReadEventLogs>("Bunny.Shield.ReadEventLogs");

/** Event-log reads on the bound Shield zone. */
export interface ReadEventLogsClient {
  /**
   * One page of a day's events, newest first. `date` is written
   * `MM-dd-yyyy`; pass a page's `continuationToken` for the next one.
   */
  getEventLogs(
    request: Omit<GetEventLogsRequest, "shieldZoneId">,
  ): Effect.Effect<WafLoggingResponse, GetEventLogsError, RuntimeContext>;
  /**
   * Search, filter and group the events between `from` and `to` (epoch
   * milliseconds, both required).
   */
  searchEventLogs(
    request: Omit<SearchEventLogsRequest, "shieldZoneId">,
  ): Effect.Effect<EventLogsSearchResponse, SearchEventLogsError, RuntimeContext>;
  /** Every event between `from` and `to` matching the filters, as a CSV stream. */
  exportEventLogs(
    request: Omit<ExportEventLogsRequest, "shieldZoneId">,
  ): Effect.Effect<ExportEventLogsResponse, ExportEventLogsError, RuntimeContext>;
}

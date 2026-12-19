import type {
  GetPullZoneLogError,
  GetPullZoneLogRequest,
  GetPullZoneLogResponse,
  ListPullZoneLogsError,
  ListPullZoneLogsRequest,
  LogQueryResponse,
} from "@distilled.cloud/bunny/logging";
import * as Binding from "alchemy/Binding";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import type * as Effect from "effect/Effect";
import type { PullZone } from "../CDN/PullZone.ts";

/**
 * Binding that lets runtime code read the access logs of one bunny.net pull
 * zone: query the last three days with filters, or stream a whole day.
 *
 * The zone must have `logging` on (the default). The host's scoped API key
 * gets `PullZone.Logs` on the bound zone and nothing else; the logging API
 * (`logging.bunnycdn.com`) takes the same key as the account API. Client
 * addresses come back anonymized unless the zone turns `logIpAnonymization`
 * off. Works on any host. Provide {@link ReadLogsHttp} on the host.
 *
 * ### Querying access logs
 * **Example:** List the latest server errors from a Cloudflare Worker
 * ```typescript
 * import * as Bunny from "@alchemy.run/bunny";
 * import * as Cloudflare from "@alchemy.run/cloudflare";
 * import * as Effect from "effect/Effect";
 * import * as HttpServerResponse from "effect/http/HttpServerResponse";
 *
 * export const Site = Bunny.CDN.PullZone("Site", { originUrl: "https://example.com" });
 *
 * export default class Monitor extends Cloudflare.Worker<Monitor>()(
 *   "Monitor",
 *   { main: import.meta.url },
 *   Effect.gen(function* () {
 *     const site = yield* Site;
 *     const logs = yield* Bunny.Logging.ReadLogs(site);
 *     return {
 *       fetch: Effect.gen(function* () {
 *         const errors = yield* logs.listLogs({ status: "5xx", limit: 20 });
 *         return yield* HttpServerResponse.json(
 *           (errors.data ?? []).map((entry) => ({ url: entry.url, status: entry.statusCode })),
 *         );
 *       }).pipe(Effect.orDie),
 *     };
 *   }).pipe(Effect.provide(Bunny.Logging.ReadLogsHttp)),
 * ) {}
 * ```
 *
 * **Example:** Page through one hour of cache misses
 * ```typescript
 * const page = yield* logs.listLogs({
 *   from: "2026-12-19T10:00:00Z",
 *   to: "2026-12-19T11:00:00Z",
 *   cacheStatus: "MISS",
 *   order: "asc",
 *   limit: 1000,
 *   offset: 0,
 * });
 * // page.pagination.hasMore: ask again with offset + 1000
 * ```
 *
 * ### Downloading a day's log
 * **Example:** Stream a day's log to the caller
 * ```typescript
 * // one line per request, fields separated by `|`
 * const log = yield* logs.getLog({ date: "12-19-26" }).pipe(
 *   Effect.catchTag("PullZoneLogsNotFound", () => Effect.succeed(undefined)),
 * );
 * if (log === undefined) return HttpServerResponse.empty({ status: 404 });
 * return HttpServerResponse.stream(log.body, { contentType: "text/plain" });
 * ```
 *
 * @binding
 * @product Logging
 */
export interface ReadLogs extends Binding.Service<
  ReadLogs,
  "Bunny.Logging.ReadLogs",
  (zone: PullZone) => Effect.Effect<ReadLogsClient>
> {}

export const ReadLogs = Binding.Service<ReadLogs>("Bunny.Logging.ReadLogs");

/** Access-log reads on the bound pull zone. */
export interface ReadLogsClient {
  /**
   * Query the zone's access logs, newest first. Covers the last three days;
   * a range defaults to the last 24 hours and a page to 100 entries.
   */
  listLogs(
    request?: Omit<ListPullZoneLogsRequest, "pullZoneId">,
  ): Effect.Effect<LogQueryResponse, ListPullZoneLogsError, RuntimeContext>;
  /**
   * Download one day's log as a stream of `|`-separated lines. `date` is
   * written `MM-dd-yy`. Fails with `PullZoneLogsNotFound` for a day without
   * requests, and with `TooManyRequests` when the same day was exported a
   * few seconds before: use `listLogs` with `from` to follow new entries.
   */
  getLog(
    request: Omit<GetPullZoneLogRequest, "pullZoneId">,
  ): Effect.Effect<GetPullZoneLogResponse, GetPullZoneLogError, RuntimeContext>;
}

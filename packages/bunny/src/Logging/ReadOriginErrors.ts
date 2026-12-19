import type {
  ListOriginErrorLogsError,
  ListOriginErrorLogsRequest,
  LogResponse,
} from "@distilled.cloud/bunny/origin-errors";
import * as Binding from "alchemy/Binding";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import type * as Effect from "effect/Effect";
import type { PullZone } from "../CDN/PullZone.ts";

/**
 * Binding that lets runtime code read the origin error log of one bunny.net
 * pull zone: the requests of a day that bunny.net could not fetch from the
 * origin, with the error, status code and edge region of each.
 *
 * `dateTime` is the day, written `MM-dd-yyyy`; a day without errors answers
 * an empty list.
 *
 * The origin error API (`cdn-origin-logging.bunny.net`) takes the host's
 * scoped API key, but checks it for `PullZone.Read` on the zone: it refuses
 * a key that holds only `PullZone.Logs` (verified live 2026-12-19). So this
 * binding grants more than it uses: with `PullZone.Read` the host's key can
 * also read the bound zone's whole configuration from the account API,
 * including its `securityKey`. It still reaches no other zone and changes
 * nothing. Works on any host. Provide {@link ReadOriginErrorsHttp} on the
 * host.
 *
 * ### Reading origin errors
 * **Example:** Count a day's origin errors from a Cloudflare Worker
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
 *     const readOriginErrors = yield* Bunny.Logging.ReadOriginErrors(site);
 *     return {
 *       fetch: Effect.gen(function* () {
 *         const day = yield* readOriginErrors({ dateTime: "12-19-2026" });
 *         const errors = day.logs ?? [];
 *         return yield* HttpServerResponse.json({
 *           count: errors.length,
 *           codes: errors.map((entry) => entry.labels?.ErrorCode),
 *         });
 *       }).pipe(Effect.orDie),
 *     };
 *   }).pipe(Effect.provide(Bunny.Logging.ReadOriginErrorsHttp)),
 * ) {}
 * ```
 *
 * @binding
 * @product Logging
 */
export interface ReadOriginErrors extends Binding.Service<
  ReadOriginErrors,
  "Bunny.Logging.ReadOriginErrors",
  (
    zone: PullZone,
  ) => Effect.Effect<
    (
      request: Omit<ListOriginErrorLogsRequest, "pullZoneId">,
    ) => Effect.Effect<LogResponse, ListOriginErrorLogsError, RuntimeContext>
  >
> {}

export const ReadOriginErrors = Binding.Service<ReadOriginErrors>("Bunny.Logging.ReadOriginErrors");

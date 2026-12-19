import type {
  EdgeScriptLogsResponse,
  ListEdgeScriptLogsError,
  ListEdgeScriptLogsRequest,
} from "@distilled.cloud/bunny/scripting";
import * as Binding from "alchemy/Binding";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import type * as Effect from "effect/Effect";
import type { EdgeScript } from "./EdgeScript.ts";

/** What {@link ListLogs} takes: the logs API's filters, and the day to read. */
export interface ListLogsRequest extends Omit<ListEdgeScriptLogsRequest, "scriptId"> {
  /**
   * UTC date to read logs for, e.g. `2026-12-19`.
   * @default the current UTC date
   */
  date?: string;
}

/**
 * Binding that lets runtime code read the logs of one bunny.net Edge Script:
 * what the script wrote with `console.log`, and the runtime's own messages,
 * one UTC day at a time.
 *
 * The request takes the day (today when omitted), how many entries to
 * return, their order and filters on the `Level`, `Type` and `ServerZone`
 * labels; the script is the bound one. The host's scoped API key gets
 * `EdgeScript.Logs` on the bound script and nothing else. An entry shows up
 * a few seconds after the script wrote it, and its `log` is a JSON line:
 * `message` (what was logged, with its newline), `level`, `message_type`
 * (`User` for the script's own output), `timestamp` and `script_version`. Works on any host. Provide
 * {@link ListLogsHttp} on the host.
 *
 * Bind another script, not the host itself: a script that binds itself
 * never finishes planning (checked 2026-12-19).
 *
 * ### Reading a script's logs
 * **Example:** Show another script's latest log lines from an Edge Script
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
 *     const listLogs = yield* Bunny.Scripting.ListLogs(api);
 *     return {
 *       fetch: Effect.gen(function* () {
 *         const page = yield* listLogs({ logsToReturn: 20 });
 *         return yield* HttpServerResponse.json(
 *           (page.logs ?? []).map((entry) => ({
 *             at: entry.timestamp,
 *             message: JSON.parse(entry.log ?? "{}").message,
 *           })),
 *         );
 *       }).pipe(Effect.orDie),
 *     };
 *   }).pipe(Effect.provide(Bunny.Scripting.ListLogsHttp)),
 * ) {}
 * ```
 *
 * **Example:** One day, oldest first
 * ```typescript
 * const page = yield* listLogs({ date: "2026-12-18", order: "asc", logsToReturn: 1000 });
 * // page.hasMoreData: whether more entries matched than were returned
 * ```
 *
 * @binding
 * @product Edge Scripting
 */
export interface ListLogs extends Binding.Service<
  ListLogs,
  "Bunny.Scripting.ListLogs",
  (
    script: EdgeScript,
  ) => Effect.Effect<
    (
      request?: ListLogsRequest,
    ) => Effect.Effect<EdgeScriptLogsResponse, ListEdgeScriptLogsError, RuntimeContext>
  >
> {}

export const ListLogs = Binding.Service<ListLogs>("Bunny.Scripting.ListLogs");

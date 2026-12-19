import type {
  GetApplicationLogLabelValuesError,
  GetApplicationLogLabelValuesRequest,
  GetApplicationLogsError,
  GetApplicationLogsRequest,
  ListApplicationLogLabelsError,
  SearchApplicationLogsResponse,
} from "@distilled.cloud/bunny/containers";
import * as Binding from "alchemy/Binding";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import type * as Effect from "effect/Effect";
import type { Application } from "./Application.ts";

/** What {@link ReadLogs} gives for the bound application. */
export interface ReadLogsClient {
  /**
   * Read log records, newest first: the last 24 hours when `from` and `to`
   * are omitted, filtered by pod, container (its id), source (`Application`
   * for what the containers wrote, `System` for bunny.net's own messages),
   * region and a free-text `search`, paged with `limit` and `offset`.
   */
  search(
    request?: Omit<GetApplicationLogsRequest, "appId">,
  ): Effect.Effect<SearchApplicationLogsResponse, GetApplicationLogsError, RuntimeContext>;
  /** The label names records can be filtered by (`pod`, `container`, …). */
  labels(): Effect.Effect<string[], ListApplicationLogLabelsError, RuntimeContext>;
  /** The values one label took in a time range (the last 24 hours by default). */
  labelValues(
    labelId: GetApplicationLogLabelValuesRequest["labelId"],
    range?: { from?: string; to?: string },
  ): Effect.Effect<string[], GetApplicationLogLabelValuesError, RuntimeContext>;
}

/**
 * Binding that lets runtime code read the logs of one bunny.net Magic
 * Containers application: what its containers wrote to stdout and stderr,
 * with the pod, container and region each record came from.
 *
 * The host's scoped API key gets `MagicContainers.Logs` on the bound
 * application and nothing else. A record shows up a few seconds after the
 * container wrote it; its `message` is an object: `log` (the line, with its
 * line ending), `stream` (`stdout` or `stderr`, on a container's own output)
 * and `time`. Works on any host. Provide {@link ReadLogsHttp} on the
 * host.
 *
 * ### Reading an application's logs
 * **Example:** Show another application's latest log lines from an Edge Script
 * ```typescript
 * import * as Bunny from "@alchemy.run/bunny";
 * import * as Effect from "effect/Effect";
 * import * as HttpServerResponse from "effect/http/HttpServerResponse";
 *
 * export const Api = Bunny.Containers.Application("Api", {
 *   image: "ghcr.io/acme/api:1.4.0",
 *   endpoints: { web: { port: 8080 } },
 * });
 *
 * export default class Dashboard extends Bunny.Scripting.EdgeScript<Dashboard>()(
 *   "Dashboard",
 *   { main: import.meta.url },
 *   Effect.gen(function* () {
 *     const api = yield* Api;
 *     const logs = yield* Bunny.Containers.ReadLogs(api);
 *     return {
 *       fetch: Effect.gen(function* () {
 *         const page = yield* logs.search({ source: ["Application"], limit: 20 });
 *         return yield* HttpServerResponse.json(
 *           (page.items ?? []).map((record) => ({
 *             at: record.timestamp,
 *             pod: record.labels?.pod,
 *             message: (record.message as { log?: string }).log,
 *           })),
 *         );
 *       }).pipe(Effect.orDie),
 *     };
 *   }).pipe(Effect.provide(Bunny.Containers.ReadLogsHttp)),
 * ) {}
 * ```
 *
 * **Example:** The pods that logged in the last day
 * ```typescript
 * const labels = yield* logs.labels(); // ["pod", "container", "source", ...]
 * const pods = yield* logs.labelValues("pod");
 * ```
 *
 * @binding
 * @product Magic Containers
 */
export interface ReadLogs extends Binding.Service<
  ReadLogs,
  "Bunny.Containers.ReadLogs",
  (application: Application) => Effect.Effect<ReadLogsClient>
> {}

export const ReadLogs = Binding.Service<ReadLogs>("Bunny.Containers.ReadLogs");

import * as scripting from "@distilled.cloud/bunny/scripting";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as BunnyBindings from "../BunnyBindings.ts";
import { makeHttpEdgeScriptBinding } from "./EdgeScriptHttp.ts";
import { ListLogs, type ListLogsRequest } from "./ListLogs.ts";

/**
 * Runtime layer for {@link ListLogs} over the Edge Script logs API
 * (`scripting-logging.bunny.net`). The host's scoped API key holds
 * `EdgeScript.Logs` on the bound script.
 *
 * @layer
 * @provides Bunny.Scripting.ListLogs
 * @product Edge Scripting
 */
export const ListLogsHttp = Layer.effect(
  ListLogs,
  makeHttpEdgeScriptBinding({
    operations: Effect.all({
      today: BunnyBindings.withCredentials(scripting.listEdgeScriptLogs),
      byDate: BunnyBindings.withCredentials(scripting.listEdgeScriptLogsByDate),
    }),
    permission: "EdgeScript.Logs",
    bind: (bind, script) => bind`Bunny.Scripting.ListLogs(${script})`,
    makeClient:
      (logs, scriptId) =>
      ({ date, ...request }: ListLogsRequest = {}) =>
        Effect.flatMap(scriptId, (id) =>
          date === undefined
            ? logs.today({ ...request, scriptId: id })
            : logs.byDate({ ...request, scriptId: id, date }),
        ),
  }),
);

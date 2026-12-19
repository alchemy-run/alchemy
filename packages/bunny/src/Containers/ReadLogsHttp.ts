import * as containers from "@distilled.cloud/bunny/containers";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as BunnyBindings from "../BunnyBindings.ts";
import { makeHttpApplicationBinding } from "./ApplicationHttp.ts";
import { ReadLogs } from "./ReadLogs.ts";

/**
 * Runtime layer for {@link ReadLogs} over `GET /mc/apps/{appId}/logs` and its
 * label routes. The host's scoped API key holds `MagicContainers.Logs` on
 * the bound application.
 *
 * @layer
 * @provides Bunny.Containers.ReadLogs
 * @product Magic Containers
 */
export const ReadLogsHttp = Layer.effect(
  ReadLogs,
  makeHttpApplicationBinding({
    operations: Effect.all({
      search: BunnyBindings.withCredentials(containers.getApplicationLogs),
      labels: BunnyBindings.withCredentials(containers.listApplicationLogLabels),
      labelValues: BunnyBindings.withCredentials(containers.getApplicationLogLabelValues),
    }),
    permission: "MagicContainers.Logs",
    bind: (bind, application) => bind`Bunny.Containers.ReadLogs(${application})`,
    makeClient: (logs, appId) => ({
      search: (request) => Effect.flatMap(appId, (appId) => logs.search({ ...request, appId })),
      labels: () =>
        Effect.flatMap(appId, (appId) =>
          Effect.map(logs.labels({ appId }), (page) => page.items ?? []),
        ),
      labelValues: (labelId, range) =>
        Effect.flatMap(appId, (appId) =>
          Effect.map(logs.labelValues({ ...range, appId, labelId }), (page) => page.items ?? []),
        ),
    }),
  }),
);

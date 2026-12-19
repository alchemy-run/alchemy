import * as containers from "@distilled.cloud/bunny/containers";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as BunnyBindings from "../BunnyBindings.ts";
import { makeHttpApplicationBinding } from "./ApplicationHttp.ts";
import { Restart } from "./Restart.ts";

/**
 * Runtime layer for {@link Restart} over `POST /mc/apps/{appId}/restart` and
 * `POST /mc/apps/{appId}/pods/{podId}/recreate`. The host's scoped API key
 * holds `MagicContainers.Update` on the bound application.
 *
 * @layer
 * @provides Bunny.Containers.Restart
 * @product Magic Containers
 */
export const RestartHttp = Layer.effect(
  Restart,
  makeHttpApplicationBinding({
    operations: Effect.all({
      restart: BunnyBindings.withCredentials(containers.restartApplication),
      recreatePod: BunnyBindings.withCredentials(containers.recreatePod),
    }),
    permission: "MagicContainers.Update",
    bind: (bind, application) => bind`Bunny.Containers.Restart(${application})`,
    makeClient: (pods, appId) => ({
      restart: () => Effect.flatMap(appId, (appId) => Effect.asVoid(pods.restart({ appId }))),
      recreatePod: (podId) =>
        Effect.flatMap(appId, (appId) => Effect.asVoid(pods.recreatePod({ appId, podId }))),
    }),
  }),
);

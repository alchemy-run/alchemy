import * as containers from "@distilled.cloud/bunny/containers";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as BunnyBindings from "../BunnyBindings.ts";
import { makeHttpApplicationBinding } from "./ApplicationHttp.ts";
import { Exec } from "./Exec.ts";

/**
 * Runtime layer for {@link Exec} over `POST /mc/apps/{appId}/exec`. The
 * host's scoped API key holds `MagicContainers.Update` on the bound
 * application.
 *
 * @layer
 * @provides Bunny.Containers.Exec
 * @product Magic Containers
 */
export const ExecHttp = Layer.effect(
  Exec,
  makeHttpApplicationBinding({
    operations: BunnyBindings.withCredentials(containers.execApp),
    permission: "MagicContainers.Update",
    bind: (bind, application) => bind`Bunny.Containers.Exec(${application})`,
    makeClient: (exec, appId) => (request) =>
      Effect.flatMap(appId, (appId) => exec({ ...request, appId })),
  }),
);

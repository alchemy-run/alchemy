import * as containers from "@distilled.cloud/bunny/containers";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as BunnyBindings from "../BunnyBindings.ts";
import { makeHttpApplicationBinding } from "./ApplicationHttp.ts";
import { GetOverview } from "./GetOverview.ts";

/**
 * Runtime layer for {@link GetOverview} over `GET /mc/apps/{appId}/overview`.
 * The host's scoped API key holds `MagicContainers.Read` on the bound
 * application.
 *
 * @layer
 * @provides Bunny.Containers.GetOverview
 * @product Magic Containers
 */
export const GetOverviewHttp = Layer.effect(
  GetOverview,
  makeHttpApplicationBinding({
    operations: BunnyBindings.withCredentials(containers.getApplicationOverview),
    permission: "MagicContainers.Read",
    bind: (bind, application) => bind`Bunny.Containers.GetOverview(${application})`,
    makeClient: (overview, appId) => () => Effect.flatMap(appId, (appId) => overview({ appId })),
  }),
);

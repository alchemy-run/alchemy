import * as scripting from "@distilled.cloud/bunny/scripting";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as BunnyBindings from "../BunnyBindings.ts";
import { makeHttpEdgeScriptBinding } from "./EdgeScriptHttp.ts";
import { GetStatistics } from "./GetStatistics.ts";

/**
 * Runtime layer for {@link GetStatistics} over
 * `GET /compute/script/{id}/statistics`. The host's scoped API key holds
 * `EdgeScript.Statistics` on the bound script.
 *
 * @layer
 * @provides Bunny.Scripting.GetStatistics
 * @product Edge Scripting
 */
export const GetStatisticsHttp = Layer.effect(
  GetStatistics,
  makeHttpEdgeScriptBinding({
    operations: BunnyBindings.withCredentials(scripting.getEdgeScriptStatistics),
    permission: "EdgeScript.Statistics",
    bind: (bind, script) => bind`Bunny.Scripting.GetStatistics(${script})`,
    makeClient: (statistics, scriptId) => (request) =>
      Effect.flatMap(scriptId, (id) => statistics({ ...request, id })),
  }),
);

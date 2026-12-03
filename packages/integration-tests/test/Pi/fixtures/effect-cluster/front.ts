/**
 * The front of the Pi suite: a Docker service on the database's network
 * that reaches the sessions' entities through the pool's gateway.
 */
import * as Docker from "@alchemy.run/docker";
import * as Cluster from "@alchemy.run/effect-cluster";
import * as Effect from "effect/Effect";
import { app } from "../processes.ts";
import { PiDatabase } from "./cluster.ts";
import PiClusterLive from "./live.ts";

export default class PiClusterFront extends Docker.Service<PiClusterFront>()(
  "ClusterPiFront",
  Effect.gen(function* () {
    const database = yield* Cluster.Database.Database;
    return {
      main: import.meta.url,
      port: 3000,
      ports: [{ internal: 3000 }],
      networks: database.network?.kind === "docker" ? [{ name: database.network.name }] : [],
    };
  }).pipe(Effect.provide(PiDatabase)),
  Effect.gen(function* () {
    return { fetch: yield* app };
  }).pipe(Effect.provide(PiClusterLive)),
) {}

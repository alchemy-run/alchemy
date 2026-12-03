/**
 * The front of the Rivet Pi suite: a Docker service on the control plane's
 * network that reaches the sessions' objects through the gateway.
 */
import * as Docker from "@alchemy.run/docker";
import * as Rivet from "@alchemy.run/rivet";
import * as Effect from "effect/Effect";
import { app } from "../processes.ts";
import { PiRivetControlPlane } from "./cluster.ts";
import PiRivetSessions from "./live.ts";

export default class PiRivetFront extends Docker.Service<PiRivetFront>()(
  "PiRivetFront",
  Effect.gen(function* () {
    const cluster = yield* Rivet.Cluster;
    return {
      main: import.meta.url,
      port: 3000,
      // On a free port: the suite reads it from `ports` after the deploy.
      ports: [{ internal: 3000 }],
      networks: cluster.network?.kind === "docker" ? [{ name: cluster.network.name }] : [],
      // Only the nodes load RivetKit; the front reaches actors over HTTP.
      build: { input: { external: ["rivetkit", /^rivetkit\//, /^@rivetkit\//] } },
    };
  }).pipe(Effect.provide(PiRivetControlPlane)),
  Effect.gen(function* () {
    return { fetch: yield* app };
  }).pipe(Effect.provide(PiRivetSessions)),
) {}

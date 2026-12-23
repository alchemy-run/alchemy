/** A local control plane and a pool of its own for the telemetry suite. */
import * as RivetDocker from "@alchemy.run/rivet/Docker";
import * as Layer from "effect/Layer";

// On a free port, so the suite runs beside itself in other worktrees.
export const Cluster = RivetDocker.SwarmControlPlane("RivetTelemetry", { port: 0 });
export const Traced = RivetDocker.SwarmPool("Traced").pipe(Layer.provide(Cluster));

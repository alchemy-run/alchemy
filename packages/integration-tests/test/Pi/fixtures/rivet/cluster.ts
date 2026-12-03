/** The control plane and the two-node pool the Rivet Pi suite runs on. */
import * as RivetDocker from "@alchemy.run/rivet/Docker";
import * as Layer from "effect/Layer";

// On a free port, so the suite runs beside itself and other suites.
export const PiRivetControlPlane = RivetDocker.SwarmControlPlane("PiRivet", { port: 0 });
export const PiRivetPool = RivetDocker.SwarmPool("PiRivetPool", { replicas: 2 }).pipe(
  Layer.provide(PiRivetControlPlane),
);

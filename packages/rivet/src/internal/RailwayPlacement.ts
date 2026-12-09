/**
 * Where a Railway pool's nodes run, beside a control plane on Railway.
 *
 * @internal
 */
import * as Railway from "@alchemy.run/railway";
import * as Effect from "effect/Effect";
import type { ClusterShape } from "../Cluster.ts";
import type { Network } from "../Railway/Network.ts";

type Placement = Network | { readonly kind: "none" };

/**
 * The network a Railway pool's nodes join: the control plane's project,
 * when it runs on Railway and the pool names no project of its own, so
 * nodes reach it over the private network. Otherwise none, and nodes
 * connect to its public endpoint.
 */
export const railwayNetwork = (
  cluster: ClusterShape,
  project: Railway.ServiceProps["project"] | undefined,
): Placement =>
  cluster.network?.kind === "railway" && project === undefined ? cluster.network : { kind: "none" };

/** The project and environment a Railway pool's nodes run in. */
export const railwayPlacement = Effect.fn(function* (
  id: string,
  network: Placement,
  project: Railway.ServiceProps["project"] | undefined,
) {
  if (network.kind === "railway") {
    return {
      project: network.project as Railway.ServiceProps["project"],
      environment: network.environment as Railway.ServiceProps["environment"],
    };
  }
  return {
    project: project ?? (yield* Railway.Project(`${id}Project`, {})),
    environment: undefined,
  };
});

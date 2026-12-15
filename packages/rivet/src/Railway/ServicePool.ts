import * as Railway from "@alchemy.run/railway";
import * as Effect from "effect/Effect";
import {
  bundleNodes,
  isImageProgram,
  makePoolLayer,
  nodeEnvironment,
  type PoolSettings,
} from "../internal/PoolHost.ts";
import { railwayNetwork, railwayPlacement } from "../internal/RailwayPlacement.ts";

export interface ServicePoolOptions extends PoolSettings {
  /**
   * Railway Project the nodes run in. Defaults to the control plane's
   * project when it runs on Railway (`RivetRailway.ServiceControlPlane`),
   * where nodes reach it over the private network, and to a Project of
   * the pool's own otherwise.
   */
  project?: Railway.ServiceProps["project"];
  /**
   * Railway region of the nodes, such as `us-west2`.
   * @default the workspace's default region
   */
  region?: string;
  /**
   * Number of node replicas.
   * @default the service's current count (1 on create)
   */
  replicas?: number;
  /**
   * CPU and memory each node may use.
   * @default the workspace's default limits
   */
  limits?: Railway.ServiceLimits;
}

/**
 * Run a pool's nodes on Railway: a pool on the control plane, and a
 * Railway Service that runs every `Rivet.DurableObject` given this pool.
 * Nodes only connect out to the control plane, so the Service has no
 * public domain and works with any control plane it can reach:
 * `RivetRailway.ServiceControlPlane` in the same project, over the private
 * network, or `RivetCloud.ControlPlane` or one on another cloud, over its
 * public endpoint.
 *
 * Every Durable Object given the same pool shares its nodes: declare the
 * pool once and provide it to each class.
 *
 * Railway's API has no way to keep a variable's value out of the
 * Service's configuration: a variable can only be sealed in the dashboard.
 * So the control plane's token, and every secret a class reads as
 * config, are service variables, readable by anyone who can read the
 * project's variables.
 *
 * ### Running Durable Objects on Railway
 * **Example:** Nodes and control plane on Railway
 * ```typescript
 * export const Cluster = RivetRailway.ServiceControlPlane("Rivet");
 * export const Default = RivetRailway.ServicePool("Default", { replicas: 2 }).pipe(
 *   Layer.provide(Cluster),
 * );
 * ```
 *
 * **Example:** Nodes on Railway, control plane on Fly
 * ```typescript
 * export const Cluster = RivetFly.MachineControlPlane("Rivet");
 * export const Default = RivetRailway.ServicePool("Default").pipe(Layer.provide(Cluster));
 * ```
 *
 * @primitive
 */
export const ServicePool = (id: string, options: ServicePoolOptions = {}) =>
  makePoolLayer({
    label: "RivetRailway.ServicePool",
    id,
    settings: options,
    expected: "a reachable control plane",
    network: (cluster) => railwayNetwork(cluster, options.project),
    // Every class the pool hosts is bundled into the node program;
    // RivetKit is installed beside it (it loads a native addon).
    nodes: Effect.fn(function* (nodes) {
      const { project, environment } = yield* railwayPlacement(id, nodes.network, options.project);
      yield* Railway.Service(`${id}Nodes`, {
        project,
        environment,
        // A Rust program is its own image: Railway builds its staged crate.
        ...(isImageProgram(nodes.program)
          ? { context: nodes.program.context }
          : {
              main: (yield* bundleNodes("railway", id, nodes.program)) as unknown as string,
              build: { install: { rivetkit: options.rivetkitVersion ?? nodes.rivetkitVersion } },
            }),
        publicDomain: false,
        // Nodes serve no HTTP: Railway marks them live once they start.
        healthcheckPath: null,
        region: options.region,
        replicas: options.replicas,
        limits: options.limits,
        env: nodeEnvironment(nodes),
      });
    }),
  });

import * as Railway from "@alchemy.run/railway";
import * as Effect from "effect/Effect";
import { railwayNetwork, railwayPlacement } from "../internal/RailwayPlacement.ts";
import {
  makeServicesLayer,
  servicesEnvironment,
  type ServicesPoolSettings,
} from "../internal/ServicesHost.ts";

export interface ServicesPoolOptions extends ServicesPoolSettings {
  /**
   * The Railway project to run in.
   * @default the control plane's project when it runs on Railway, a
   * project of the pool's own otherwise
   */
  project?: Railway.Project;
  /**
   * Railway region of the service.
   */
  region?: string;
}

/**
 * Run Rivet Services on Railway: the `services` pool on the control plane,
 * and a Railway service running Rivet's prebuilt Services node, which hosts
 * Durable Streams and agentOS. It has no public domain and only connects
 * out: callers reach every stream through the control plane's gateway, with
 * its token. Works with any control plane it can reach: a
 * `RivetRailway.ServiceControlPlane` in the same project over the private
 * network, or one elsewhere over its public endpoint.
 *
 * Railway's API has no way to keep a variable's value out of the
 * Service's configuration: a variable can only be sealed in the dashboard.
 * So the control plane's token is a service variable, readable by
 * anyone who can read the project's variables.
 *
 * ### Running Rivet Services on Railway
 * **Example:** Services for a control plane elsewhere
 * ```typescript
 * export const Services = RivetRailway.ServicesPool("Services").pipe(Layer.provide(Cluster));
 * ```
 *
 * @primitive
 */
export const ServicesPool = (id: string, options: ServicesPoolOptions = {}) =>
  makeServicesLayer({
    label: "RivetRailway.ServicesPool",
    id,
    settings: options,
    expected: "a reachable control plane",
    network: (cluster) => railwayNetwork(cluster, options.project),
    nodes: Effect.fn(function* (nodes) {
      const { project, environment } = yield* railwayPlacement(id, nodes.network, options.project);
      yield* Railway.Service(`${id}Nodes`, {
        project,
        environment,
        image: nodes.image,
        publicDomain: false,
        // Nodes serve no HTTP: Railway marks them live once they start.
        healthcheckPath: null,
        region: options.region,
        env: servicesEnvironment(nodes),
      });
    }),
  });

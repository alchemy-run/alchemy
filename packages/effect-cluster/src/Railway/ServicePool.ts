import * as Railway from "@alchemy.run/railway";
import * as Output from "alchemy/Output";
import * as Effect from "effect/Effect";
import { GATEWAY_PORT } from "../internal/Gateway.ts";
import { makePoolLayer, type PoolSettings } from "../internal/PoolHost.ts";

export interface ServicePoolOptions extends PoolSettings {
  /**
   * Number of runners: replicas of the pool's Railway Service.
   * @default 2
   */
  replicas?: number;
  /**
   * Railway region of the runners, such as `us-west2`.
   * @default the workspace's default region
   */
  region?: string;
  /**
   * CPU and memory each runner may use.
   * @default the workspace's default limits
   */
  limits?: Railway.ServiceLimits;
  /**
   * The Railway project runners run in when the database is on none, such
   * as `Cluster.Database.fromUrl`. Ignored when the database is on Railway:
   * runners run in its project.
   * @default a Project of the pool's own
   */
  project?: Railway.ServiceProps["project"];
  /**
   * Serve the gateway on a public `https://{name}.up.railway.app` domain.
   * Set it to `false` to keep the gateway on the project's private network,
   * at `http://{name}.railway.internal:34500`, where only services in the
   * project reach it.
   * @default true
   */
  publicDomain?: boolean;
  /**
   * Seconds Railway gives a replica it is replacing to finish before it is
   * stopped: a runner hands its shards back as it shuts down.
   * @default 30
   */
  drainingSeconds?: number;
}

/**
 * Run a pool of Effect Cluster runners on Railway: a Railway Service whose
 * replicas host every class given this pool, in the database's project.
 * Runners talk to each other and the database over the project's private
 * network. Every replica sits behind the same `{name}.railway.internal`
 * name, so each runner advertises its own private address, the one of that
 * name's addresses that is its own. The gateway is served on
 * `https://{name}.up.railway.app` to callers anywhere, with the pool's
 * token, or only on the private network with `publicDomain: false`.
 *
 * Railway moves traffic to a new replica once its gateway answers
 * `/health`. During a redeploy the old and new replicas run side by side:
 * each shard stays locked to one runner, and moves to a new one as the
 * old replica stops and releases it. Railway gives the old replica
 * `drainingSeconds` to do so.
 *
 * ### Running on Railway
 * **Example:** Two runners and their database in one project
 * ```typescript
 * export const Project = Railway.Project("App");
 * export const Database = ClusterRailway.Database("Cluster", { project: Project });
 * export const Default = ClusterRailway.ServicePool("Default", { replicas: 2 }).pipe(
 *   Layer.provide(Database),
 * );
 * ```
 *
 * **Example:** Larger runners with a private gateway
 * ```typescript
 * export const Default = ClusterRailway.ServicePool("Default", {
 *   replicas: 3,
 *   limits: { cpu: 2, memoryBytes: 2 * 1024 ** 3 },
 *   publicDomain: false,
 * }).pipe(Layer.provide(Database));
 * ```
 *
 * @primitive
 */
export const ServicePool = (id: string, options: ServicePoolOptions = {}) => {
  const publicDomain = options.publicDomain !== false;
  return makePoolLayer({
    label: "ClusterRailway.ServicePool",
    id,
    settings: options,
    expected: "a Railway project (ClusterRailway.Database)",
    // Railway service names are at most 32 characters.
    nameLength: 32,
    network: (database) => (database.network?.kind === "railway" ? database.network : undefined),
    ownNetwork: Effect.map(
      options.project === undefined
        ? Railway.Project(`${id}Project`, {})
        : Effect.succeed(options.project),
      (project) => ({ kind: "railway" as const, project }),
    ),
    gateway: (name) =>
      Effect.succeed({
        url: publicDomain
          ? `https://${name}.up.railway.app`
          : `http://${name}.railway.internal:${GATEWAY_PORT}`,
      }),
    nodes: ({ network, name, program, environment }) =>
      Railway.Service(`${id}Pool`, {
        project: network.project as Railway.ServiceProps["project"],
        environment: network.environment as Railway.ServiceProps["environment"],
        name,
        context: program.pipe(Output.map((p) => p.dir)) as unknown as string,
        region: options.region,
        replicas: options.replicas ?? 2,
        limits: options.limits,
        port: GATEWAY_PORT,
        publicDomain,
        subdomain: publicDomain ? name : undefined,
        // Traffic moves to a new replica once its gateway answers.
        healthcheckPath: "/health",
        drainingSeconds: options.drainingSeconds ?? 30,
        env: environment.pipe(
          Output.map((env) => ({
            ...env,
            // The private network is IPv6 in older environments.
            CLUSTER_LISTEN_HOST: "::",
            // Every replica resolves under the Service's private name; each
            // runner advertises the address of it that is its own.
            CLUSTER_PEERS: `${name}.railway.internal`,
          })),
        ) as unknown as Record<string, string>,
      }).pipe(Effect.asVoid),
  });
};

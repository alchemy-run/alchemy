import * as Railway from "@alchemy.run/railway";
import * as Output from "alchemy/Output";
import * as Effect from "effect/Effect";
import { GATEWAY_PORT } from "../internal/Gateway.ts";
import { makePoolLayer, type PoolSettings } from "../internal/PoolHost.ts";

export { RUNNER_DOCKERFILE } from "../internal/PoolHost.ts";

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
   * Seconds Railway gives a replica it is replacing to finish before it is
   * stopped: a runner hands its shards back as it shuts down.
   * @default 30
   */
  drainingSeconds?: number;
  /**
   * The runner image's Dockerfile, for runners that need more than Node,
   * such as a package a class loads from disk at runtime (a WebAssembly
   * file, a worker script) that the bundle can't carry. It must copy `*.mjs`
   * into `/app` and run `/app/runner.mjs`: extend {@link RUNNER_DOCKERFILE}.
   * @default RUNNER_DOCKERFILE
   */
  dockerfile?: string;
}

/**
 * Run a pool of Effect Cluster runners on Railway: a Railway Service whose
 * replicas host every class given this pool, in the database's project.
 * Runners talk to each other and the database over the project's private
 * network. Every replica sits behind the service's one
 * `*.railway.internal` name, so each runner advertises its own private
 * IPv6 address to the others instead. The gateway
 * is served to callers anywhere, with the pool's token, on
 * `https://{name}.up.railway.app`: a domain claimed by name, so callers
 * know it before the pool exists. The name is global across Railway, so a
 * pool `name` another service holds fails the deploy.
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
 * **Example:** Larger runners
 * ```typescript
 * export const Default = ClusterRailway.ServicePool("Default", {
 *   replicas: 3,
 *   limits: { cpu: 2, memoryBytes: 2 * 1024 ** 3 },
 * }).pipe(Layer.provide(Database));
 * ```
 *
 * **Example:** Runners with a package installed beside the bundle
 * ```typescript
 * export const Default = ClusterRailway.ServicePool("Default", {
 *   // The package loads its .wasm from disk, which the bundle can't carry.
 *   dockerfile: ClusterRailway.RUNNER_DOCKERFILE.replace(
 *     "WORKDIR /app\n",
 *     "WORKDIR /app\nRUN npm install --omit=dev --no-package-lock quickjs-wasi\n",
 *   ),
 * }).pipe(Layer.provide(Database));
 * ```
 *
 * ### Reading configuration in a hosted class
 * Values read during construction stay Redacted in the class, pool and
 * Railway Service state. Each runner receives the original value through Config.
 *
 * **Example:** Read a token before building the entity's handlers
 * ```typescript
 * const token = yield* Config.Redacted("API_TOKEN");
 * ```
 *
 * @primitive
 */
export const ServicePool = (id: string, options: ServicePoolOptions = {}) =>
  makePoolLayer({
    label: "ClusterRailway.ServicePool",
    id,
    settings: options,
    expected: "a Railway project (ClusterRailway.Database)",
    ...(options.dockerfile === undefined ? {} : { dockerfile: options.dockerfile }),
    // The gateway's subdomain: Railway clips names to 32 characters.
    nameLength: 32,
    network: (database) => (database.network?.kind === "railway" ? database.network : undefined),
    ownNetwork: Effect.map(
      options.project === undefined
        ? Railway.Project(`${id}Project`, {})
        : Effect.succeed(options.project),
      (project) => ({ kind: "railway" as const, project }),
    ),
    gateway: (name) => Effect.succeed({ url: `https://${name}.up.railway.app` }),
    nodes: ({ network, name, program, environment }) =>
      Railway.Service(`${id}Pool`, {
        project: network.project as Railway.ServiceProps["project"],
        environment: network.environment as Railway.ServiceProps["environment"],
        // The service keeps a name Alchemy generates, which marks it as this
        // stack's: Railway has no tags, and a name of our choosing would read
        // as someone else's service after an interrupted create.
        context: program.pipe(Output.map((p) => p.dir)) as unknown as string,
        region: options.region,
        replicas: options.replicas ?? 2,
        limits: options.limits,
        port: GATEWAY_PORT,
        subdomain: name,
        // Traffic moves to a new replica once its gateway answers.
        healthcheckPath: "/health",
        drainingSeconds: options.drainingSeconds ?? 30,
        env: environment.pipe(
          Output.map((env) => ({
            ...env,
            // Replicas reach each other over the private network's IPv6
            // addresses, which each runner advertises.
            CLUSTER_LISTEN_HOST: "::",
          })),
        ),
      }).pipe(Effect.asVoid),
  });

import * as Railway from "@alchemy.run/railway";
import * as Output from "alchemy/Output";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import { Cluster } from "../Cluster.ts";
import { adminToken } from "../internal/AdminToken.ts";
import { objectStorageEnvironment, type ObjectStorage } from "../internal/ObjectStorage.ts";
import { Namespace } from "../Namespace.ts";
import { Network } from "./Network.ts";

export { type ObjectStorage } from "../internal/ObjectStorage.ts";

/** The engine release `RivetRailway.ServiceControlPlane` runs by default. */
export const DEFAULT_ENGINE_IMAGE = "rivetdev/engine:3.1.1";

const DATA_PATH = "/var/lib/rivet";
const API_PORT = 6420;

export interface ServiceControlPlaneProps {
  /**
   * Railway Project the engine runs in. Pools in the same project and
   * environment reach it over the project's private network.
   * @default a Project of the control plane's own
   */
  project?: Railway.ServiceProps["project"];
  /**
   * Environment of {@link project} the engine runs in.
   * @default the project's primary environment
   */
  environment?: Railway.ServiceProps["environment"];
  /**
   * Railway region of the engine and its volume, such as `us-west2`.
   * @default the workspace's default region
   */
  region?: string;
  /**
   * CPU and memory each engine may use.
   * @default the workspace's default limits
   */
  limits?: Railway.ServiceLimits;
  /**
   * Engine image.
   * @default "rivetdev/engine:3.1.1"
   */
  image?: string;
  /**
   * Where the engine keeps the durable copy of every actor's data: an
   * S3-compatible bucket, such as a `Railway.Bucket`, or a GCS bucket.
   * Without it, the engine keeps it on its volume.
   */
  objectStorage?: ObjectStorage;
  /**
   * Further engine configuration, as the engine's environment variables:
   * `RIVET__` and the config path in upper case, `__` between levels
   * (`RIVET__STORAGE__BALANCING__ENABLED: "false"`). An entry replaces the
   * control plane's own variable of the same name.
   */
  env?: Record<string, string | Redacted.Redacted<string>>;
}

/**
 * A Rivet control plane on Railway, as a `Rivet.Cluster` Layer: the engine
 * on a `Railway.Service` with its data on a `Railway.Volume`, a generated
 * admin token, and a namespace for the stage.
 *
 * Pools in the same Railway project — `RivetRailway.ServicePool` and
 * `RivetRailway.ServicesPool` given no `project` — run there and reach the
 * engine over the project's private network at
 * `http://{service}.railway.internal:6420`. The engine's
 * `*.up.railway.app` domain is its public endpoint: deploys create the
 * namespace and pools through it, and callers and pools anywhere else
 * reach it there, with the admin token.
 *
 * Railway gives a service one volume, shared by all its replicas, so the
 * control plane is one engine. A Railway Volume keeps its data across
 * restarts and redeploys; `objectStorage` keeps the durable copy of every
 * actor's data in a bucket instead.
 *
 * Rivet 3 engines keep their data on disk and in object storage, never in
 * Postgres, so the control plane takes no database.
 *
 * Railway's API has no way to keep a variable's value out of the
 * service's configuration: a variable can only be sealed in the dashboard.
 * So the admin token is a service variable of the engine and of every
 * pool, readable by anyone who can read the project's variables.
 *
 * ### Running all of Rivet on Railway
 * **Example:** Control plane and pools in one project
 * ```typescript
 * export const Project = Railway.Project("App");
 * export const Cluster = RivetRailway.ServiceControlPlane("Rivet", { project: Project });
 * export const Default = RivetRailway.ServicePool("Default").pipe(Layer.provide(Cluster));
 * export const Services = RivetRailway.ServicesPool("Services").pipe(Layer.provide(Cluster));
 * ```
 *
 * ### Sizing and placing the engine
 * **Example:** A larger engine in Amsterdam
 * ```typescript
 * export const Cluster = RivetRailway.ServiceControlPlane("Rivet", {
 *   region: "europe-west4-drams3a",
 *   limits: { cpu: 4, memoryBytes: 8 * 1024 ** 3 },
 * });
 * ```
 *
 * ### Configuring the engine
 * **Example:** An engine setting
 * ```typescript
 * export const Cluster = RivetRailway.ServiceControlPlane("Rivet", {
 *   env: { RIVET__STORAGE__BALANCING__ENABLED: "false" },
 * });
 * ```
 *
 * @primitive
 */
export const ServiceControlPlane = (id: string, props: ServiceControlPlaneProps = {}) =>
  Layer.effect(
    Cluster,
    Effect.gen(function* () {
      if (globalThis.__ALCHEMY_RUNTIME__) {
        // Nodes and callers read their endpoint and token from their own
        // environment at runtime; the cluster is only consulted while deploying.
        return { endpoint: "", token: Redacted.make(""), namespace: "default" };
      }
      const project = props.project ?? (yield* Railway.Project(`${id}Project`, {}));
      const token = yield* adminToken(id);
      const storage =
        props.objectStorage === undefined
          ? [["RIVET__OBJECT_STORAGE__PRIMARY__FILE_SYSTEM__PATH", `${DATA_PATH}/objects`] as const]
          : yield* objectStorageEnvironment(props.objectStorage);
      const env: Record<string, unknown> = {
        RIVET__AUTH__ADMIN_TOKEN: token.text,
        RIVET__STORAGE__LOG_DIRECTORY: DATA_PATH,
        RIVET__STORAGE__AUTO_PROVISION_PARTITIONS: "true",
        RIVET__TELEMETRY__ENABLED: "false",
        // Pools reach the engine over the project's private network, which
        // is IPv6 in older environments: listen on every address.
        RIVET__API_PUBLIC__HOST: "::",
        ...Object.fromEntries(storage),
        ...props.env,
      };

      const engine = yield* Railway.Service(`${id}Engine`, {
        project,
        environment: props.environment,
        image: props.image ?? DEFAULT_ENGINE_IMAGE,
        port: API_PORT,
        region: props.region,
        limits: props.limits,
        // Railway marks a deploy live only once the engine answers.
        healthcheckPath: "/health",
        env,
      });
      const data = yield* Railway.Volume(`${id}Data`, {
        project,
        environment: props.environment,
        service: engine,
        mountPath: DATA_PATH,
        region: props.region,
      });

      // Mounting the volume restarts the engine, so the namespace is created
      // after it is mounted, and lands on the volume.
      const endpoint = Output.all(engine.url, data.volumeId).pipe(Output.map(([url]) => url ?? ""));
      const namespace = yield* Namespace(`${id}Namespace`, { endpoint, token: token.text });
      return {
        endpoint,
        nodeEndpoint: engine.dnsName.pipe(Output.map((host) => `http://${host}:${API_PORT}`)),
        network: Network({ project, environment: props.environment }),
        token: token.text,
        namespace: namespace.name,
      };
    }),
  );

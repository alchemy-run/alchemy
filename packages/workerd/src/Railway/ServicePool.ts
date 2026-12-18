import * as Railway from "@alchemy.run/railway";
import * as Output from "alchemy/Output";
import type { Stack } from "alchemy/Stack";
import * as Effect from "effect/Effect";
import type * as Layer from "effect/Layer";
import type { ClusterBucket, PoolHost } from "../Host.ts";
import { ADMIN_WORKER } from "../internal/Admin.ts";
import { shorten } from "../internal/Naming.ts";
import { makePoolLayer, type PoolSettings } from "../internal/PoolHost.ts";
import type { Providers } from "../Providers.ts";

/** Railway clips a generated domain's first label to 32 characters. */
const LABEL_LENGTH = 32;

export interface ServicePoolOptions extends PoolSettings {
  /**
   * Number of nodes. Each is one replica of the pool's Railway Service
   * running one workerd instance: it runs JavaScript on one thread, so
   * more replicas use more cores.
   * @default 2
   */
  replicas?: number;
  /**
   * Railway region of the pool.
   * @default the workspace default region
   */
  region?: Railway.ServiceProps["region"];
  /**
   * CPU and memory limits of each replica.
   * @default Railway's plan limits
   */
  limits?: Railway.ServiceLimits;
  /**
   * The Railway project the pool's Service is in. Only services of the
   * same project and environment can reach the port the nodes use between
   * themselves.
   * @default a project of the pool's own
   */
  project?: Railway.ServiceProps["project"];
  /**
   * The environment of the project the Service is in.
   * @default the project's primary environment
   */
  environment?: Railway.ServiceProps["environment"];
}

/**
 * Run a workerd pool on Railway: one Service whose replicas are the pool's
 * nodes, each serving every Worker given the pool. The nodes form a cluster
 * through the pool's bucket and reach each other on the project's private
 * network, which is IPv6.
 *
 * Railway publishes one port on each generated domain, so every Worker gets
 * a domain of its own: a Worker's `url` is `https://<name>.up.railway.app`,
 * with TLS, on a label the pool claims from the Worker's name. The label is
 * global across Railway and at most 32 characters, so a long name is cut
 * and ends in a hash.
 *
 * The pool is given its bucket as a Layer. The nodes sign in to it with a
 * key: `WorkerdCloudflare.R2Bucket` declares a bucket and a token for it,
 * and `Workerd.ExternalBucket` names one you already have.
 *
 * ### Running Workers on Railway
 * **Example:** Three replicas, with the cluster's state in R2
 * ```typescript
 * export const Bucket = WorkerdCloudflare.R2Bucket("State");
 *
 * export const Default = WorkerdRailway.ServicePool("Default", { replicas: 3 }).pipe(
 *   Layer.provide(Bucket),
 * );
 * ```
 *
 * **Example:** In a project you already declare
 * ```typescript
 * export const Project = Railway.Project("App");
 *
 * export const Default = WorkerdRailway.ServicePool("Default", { project: Project }).pipe(
 *   Layer.provide(Bucket),
 * );
 * ```
 *
 * @layer
 * @provides Workerd.PoolHost
 * @product Railway
 */
export const ServicePool = (
  id: string,
  options: ServicePoolOptions = {},
): Layer.Layer<PoolHost, never, Stack | Providers | ClusterBucket | Railway.Providers> =>
  makePoolLayer<Providers | Railway.Providers | Stack, { readonly name: string }>({
    label: "WorkerdRailway.ServicePool",
    id,
    settings: options,
    nameLength: LABEL_LENGTH,
    // Every domain is claimed by name, so each address is known up front.
    ingress: (name) => Effect.succeed({ name }),
    url: (ingress, socket) =>
      // The admin Worker has the same name on every pool: it takes the pool's.
      (socket.name === ADMIN_WORKER
        ? Effect.succeed(ingress.name)
        : shorten(socket.name, LABEL_LENGTH)
      ).pipe(Effect.map((label) => ({ url: `https://${label}.up.railway.app`, route: { label } }))),
    nodes: ({ name, program, environment, secrets, declared, stopGracePeriod }) =>
      Effect.gen(function* () {
        const admin = declared.find((socket) => socket.name === ADMIN_WORKER)!;
        const service = yield* Railway.Service(`${id}Pool`, {
          project:
            options.project ??
            ((yield* Railway.Project(`${id}Project`, {})) as Railway.ServiceProps["project"]),
          environment: options.environment,
          context: program.pipe(Output.map((p) => p.dir)) as unknown as string,
          region: options.region,
          replicas: options.replicas ?? 2,
          limits: options.limits,
          // The Service's own domain is the admin Worker's, which answers
          // the health check a new replica takes traffic after.
          port: admin.port,
          subdomain: name,
          healthcheckPath: "/health",
          // workerd hands its objects to the other nodes before it exits.
          drainingSeconds: stopGracePeriod,
          env: Output.all(environment, secrets).pipe(
            Output.map(([env, secret]) => ({
              ...env,
              ...secret,
              // The project's private network is IPv6 only.
              WORKERD_CLUSTER_FAMILY: "IPv6",
            })),
          ) as unknown as Record<string, string>,
        });
        // A generated domain for each Worker's port.
        for (const socket of declared) {
          if (socket.name === ADMIN_WORKER) continue;
          yield* Railway.ServiceDomain(`${id}${socket.name}Domain`, {
            service,
            targetPort: socket.port,
            subdomain: socket.route.route!.label as string,
          });
        }
        return service.deploymentId;
      }),
  });

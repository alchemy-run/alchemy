import * as Kubernetes from "@alchemy.run/kubernetes";
import type { Input } from "alchemy/Input";
import * as Output from "alchemy/Output";
import type { Stack } from "alchemy/Stack";
import * as Effect from "effect/Effect";
import type * as Layer from "effect/Layer";
import type { ClusterBucket, PoolHost } from "../Host.ts";
import { makePoolLayer, type PoolSettings } from "../internal/PoolHost.ts";
import type { Providers } from "../Providers.ts";

export interface DeploymentPoolOptions extends PoolSettings {
  /** The Kubernetes cluster the pods run on. */
  cluster:
    | Kubernetes.ClusterLike
    | Effect.Effect<Input<Kubernetes.ClusterLike>, never, Kubernetes.Providers>;
  /** @default "default" */
  namespace?: string;
  /**
   * Number of pods. Each is one workerd instance: it runs JavaScript on
   * one thread, so more pods use more cores.
   * @default 2
   */
  replicas?: number;
  /**
   * How the Workers' ports are exposed: inside the cluster only
   * (`ClusterIP`), on every node (`NodePort`), or through the cloud's load
   * balancer (`LoadBalancer`). With `NodePort`, a Worker whose `port` is
   * between 30000 and 32767 is published on that port of every node.
   * @default "ClusterIP"
   */
  serviceType?: "ClusterIP" | "NodePort" | "LoadBalancer";
  /** Annotations of the Service that exposes the Workers' ports. */
  serviceAnnotations?: Record<string, string>;
  /**
   * The hostname callers reach the Workers at, which each Worker's `url`
   * is built from: a load balancer's or an ingress's.
   * @default the Service's name inside the cluster
   */
  hostname?: string;
  /** Resource requests and limits for each pod's container. */
  resources?: {
    requests?: { cpu?: string; memory?: string };
    limits?: { cpu?: string; memory?: string };
  };
  /**
   * The CPU architecture of the node image.
   * @default the cluster's
   */
  architecture?: "amd64" | "arm64";
  /**
   * The pods' workload identity, for a bucket they are granted through it:
   * a Google service account on GKE, a role on EKS.
   */
  identity?: Kubernetes.Deployment["Props"]["identity"];
}

/**
 * Run a workerd pool on Kubernetes: a Deployment whose pods are the pool's
 * nodes, each serving every Worker given the pool, and a Service with one
 * port for each Worker. The pods form a cluster through the pool's bucket
 * and reach each other on port 7000 of their pod addresses.
 *
 * Traffic between pods is not encrypted, and anything that holds the
 * cluster's key and reaches port 7000 can call every Worker: run the pool
 * on a cluster that enforces NetworkPolicy, and allow port 7000 only
 * between the pool's pods. Pod addresses must be private.
 *
 * The pool is given its bucket as a Layer. `WorkerdKubernetes.VersityBucket`
 * runs a store on the cluster, which suits a local one. Give a real
 * cluster an S3, R2 or Google Cloud Storage bucket.
 *
 * ### Running Workers on Kubernetes
 * **Example:** Three pods, with a bucket the pods' identity can write
 * ```typescript
 * const State = Workerd.ExternalBucket({ url: "gs://my-cluster/prod" });
 *
 * export const Default = WorkerdKubernetes.DeploymentPool("Default", {
 *   cluster: Cluster,
 *   replicas: 3,
 *   serviceType: "LoadBalancer",
 * }).pipe(Layer.provide(State));
 * ```
 *
 * **Example:** A local kind cluster, with a store on the cluster
 * ```typescript
 * const Cluster = Kubernetes.LocalCluster("Local");
 * const Bucket = WorkerdKubernetes.VersityBucket("State", { cluster: Cluster });
 *
 * export const Default = WorkerdKubernetes.DeploymentPool("Default", { cluster: Cluster }).pipe(
 *   Layer.provide(Bucket),
 * );
 * ```
 *
 * @layer
 * @provides Workerd.PoolHost
 * @product Kubernetes
 */
export const DeploymentPool = (
  id: string,
  options: DeploymentPoolOptions,
): Layer.Layer<PoolHost, never, Stack | Providers | ClusterBucket | Kubernetes.Providers> => {
  const namespace = options.namespace ?? "default";
  const cluster: Effect.Effect<Kubernetes.ClusterLike, never, Kubernetes.Providers> =
    Effect.isEffect(options.cluster)
      ? Effect.map(options.cluster, (resolved) => resolved as Kubernetes.ClusterLike)
      : Effect.succeed(options.cluster);
  return makePoolLayer<Providers | Kubernetes.Providers, { readonly service: string }>({
    label: "WorkerdKubernetes.DeploymentPool",
    id,
    settings: options,
    // The Service that exposes the Workers is named after the pool.
    nameLength: 55,
    ingress: (name) => Effect.succeed({ service: `${name}-workers` }),
    url: ({ service }, socket) =>
      Effect.succeed({
        url: `http://${options.hostname ?? `${service}.${namespace}.svc.cluster.local`}:${socket.port}`,
      }),
    nodes: ({
      ingress,
      name,
      program,
      environment,
      secrets,
      sockets,
      clusterPort,
      stopGracePeriod,
    }) =>
      Effect.gen(function* () {
        const target = yield* cluster;
        const labels = { "app.kubernetes.io/name": name };
        const deployment = yield* Kubernetes.Deployment(`${id}Pool`, {
          cluster: target,
          name,
          namespace,
          context: program.pipe(Output.map((p) => p.dir)) as unknown as string,
          replicas: options.replicas ?? 2,
          // The Deployment's own Service: the port the pods reach each other on.
          port: clusterPort,
          serviceType: "ClusterIP",
          ...(options.resources === undefined ? {} : { resources: options.resources }),
          ...(options.architecture === undefined ? {} : { architecture: options.architecture }),
          ...(options.identity === undefined ? {} : { identity: options.identity }),
          podTemplate: {
            spec: {
              // workerd hands its objects to the other pods before it exits.
              terminationGracePeriodSeconds: stopGracePeriod,
            },
          },
          // A `Redacted` is kept in the Deployment's own Secret.
          env: Output.all(environment, secrets).pipe(
            Output.map(([env, secret]) => ({
              ...env,
              ...secret,
              // Each pod advertises its own address to the others.
              WORKERD_CLUSTER_ADVERTISE: { valueFrom: { fieldRef: { fieldPath: "status.podIP" } } },
            })),
          ) as unknown as Record<string, string>,
        });
        // One port for each Worker, on the pods the Deployment runs.
        yield* Kubernetes.Manifest(`${id}Workers`, {
          cluster: target,
          manifest: {
            apiVersion: "v1",
            kind: "Service",
            metadata: {
              name: ingress.service,
              namespace,
              labels,
              ...(options.serviceAnnotations === undefined
                ? {}
                : { annotations: options.serviceAnnotations }),
            },
            spec: {
              type: options.serviceType ?? "ClusterIP",
              selector: labels,
              ports: sockets.pipe(
                Output.map((all) =>
                  all.map((socket) => ({
                    // A port's name is at most 15 characters.
                    name: `w${socket.port}`,
                    port: socket.port,
                    targetPort: socket.port,
                    protocol: "TCP",
                    // A Worker whose port is a node port is published on it,
                    // so its address on every node is known before the deploy.
                    ...(options.serviceType === "NodePort" &&
                    socket.port >= 30000 &&
                    socket.port <= 32767
                      ? { nodePort: socket.port }
                      : {}),
                  })),
                ),
              ),
            },
          } as never,
        });
        return deployment.deploymentName;
      }),
  });
};

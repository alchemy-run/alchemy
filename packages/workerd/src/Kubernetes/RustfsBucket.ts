import * as Kubernetes from "@alchemy.run/kubernetes";
import type { Input } from "alchemy/Input";
import * as Output from "alchemy/Output";
import { Random } from "alchemy/Random";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import { ClusterBucket, type ClusterBucketShape } from "../Host.ts";
import type { Providers } from "../Providers.ts";

/** The RustFS release a `RustfsBucket` runs. */
export const DEFAULT_RUSTFS_IMAGE = "docker.io/rustfs/rustfs:1.0.6";

export interface RustfsBucketProps {
  /** The Kubernetes cluster the store runs on. */
  cluster: Kubernetes.ClusterLike | Effect.Effect<Input<Kubernetes.ClusterLike>, never, any>;
  /** @default "default" */
  namespace?: string;
  /**
   * The RustFS image to run.
   * @default "docker.io/rustfs/rustfs:1.0.6"
   */
  image?: string;
  /**
   * The size of the volume the store keeps its objects on.
   * @default "1Gi"
   */
  storage?: string;
}

/**
 * Declares a RustFS StatefulSet with a volume claim and a Service, and
 * resolves to the bucket a pool's pods keep their cluster's state in.
 * @internal
 */
export const declareRustfsBucket = (id: string, props: RustfsBucketProps) =>
  Effect.gen(function* () {
    const cluster = (
      Effect.isEffect(props.cluster) ? yield* props.cluster : props.cluster
    ) as Kubernetes.ClusterLike;
    const namespace = props.namespace ?? "default";
    const password = yield* Random(`${id}Password`, { bytes: 24 }) as unknown as Effect.Effect<
      Random,
      never,
      Providers
    >;
    const name = `${id.toLowerCase().replace(/[^a-z0-9-]+/g, "-")}-store`;
    const labels = { "app.kubernetes.io/name": name };
    const object = (kind: string, manifest: Record<string, unknown>) =>
      Kubernetes.Manifest(`${id}${kind}`, {
        cluster,
        manifest: manifest as never,
      });
    yield* object("Secret", {
      apiVersion: "v1",
      kind: "Secret",
      metadata: { name, namespace, labels },
      stringData: password.text.pipe(
        Output.map((text) => ({ accessKey: "workerd", secretKey: Redacted.value(text) })),
      ),
    });
    yield* object("Service", {
      apiVersion: "v1",
      kind: "Service",
      metadata: { name, namespace, labels },
      spec: { selector: labels, ports: [{ name: "s3", port: 9000, targetPort: "s3" }] },
    });
    const store = yield* object("StatefulSet", {
      apiVersion: "apps/v1",
      kind: "StatefulSet",
      metadata: { name, namespace, labels },
      spec: {
        serviceName: name,
        replicas: 1,
        selector: { matchLabels: labels },
        template: {
          metadata: { labels },
          spec: {
            // RustFS runs as this user, and must own its volume.
            securityContext: { fsGroup: 10001 },
            containers: [
              {
                name: "rustfs",
                image: props.image ?? DEFAULT_RUSTFS_IMAGE,
                ports: [{ name: "s3", containerPort: 9000 }],
                env: [
                  {
                    name: "RUSTFS_ACCESS_KEY",
                    valueFrom: { secretKeyRef: { name, key: "accessKey" } },
                  },
                  {
                    name: "RUSTFS_SECRET_KEY",
                    valueFrom: { secretKeyRef: { name, key: "secretKey" } },
                  },
                  // Serve only the S3 API, and do not look for updates.
                  { name: "RUSTFS_CONSOLE_ENABLE", value: "false" },
                  { name: "RUSTFS_CHECK_UPDATE", value: "false" },
                ],
                volumeMounts: [{ name: "data", mountPath: "/data" }],
              },
            ],
          },
        },
        volumeClaimTemplates: [
          {
            metadata: { name: "data" },
            spec: {
              accessModes: ["ReadWriteOnce"],
              resources: { requests: { storage: props.storage ?? "1Gi" } },
            },
          },
        ],
      },
    });
    return {
      // Ordered after the StatefulSet: pods start once the store exists.
      url: store.name.pipe(Output.map(() => "s3://cluster")),
      environment: {
        AWS_ENDPOINT_URL: `http://${name}.${namespace}.svc.cluster.local:9000`,
        AWS_REGION: "us-east-1",
        AWS_ACCESS_KEY_ID: "workerd",
        AWS_SECRET_ACCESS_KEY: password.text,
        // The store starts with no bucket: the first pod creates it.
        WORKERD_CLUSTER_BUCKET_CREATE: "1",
      },
    } satisfies ClusterBucketShape;
  });

/**
 * A cluster bucket on the Kubernetes cluster itself: a RustFS StatefulSet
 * with one pod and a volume claim. `WorkerdKubernetes.DeploymentPool`
 * declares one of its own when it is given no bucket, so declare this only
 * to share one store between pools.
 *
 * The store is one pod with one volume. It has no redundancy: losing the
 * volume loses the cluster's state, and the cluster is unavailable while
 * the pod restarts. Use it on a local cluster; give a real one an S3, R2
 * or Google Cloud Storage bucket (`Workerd.ExternalBucket`).
 *
 * ### Sharing a store between pools
 * **Example:** Two pools, one store
 * ```typescript
 * const State = WorkerdKubernetes.RustfsBucket("State", { cluster: Cluster });
 *
 * export const Default = WorkerdKubernetes.DeploymentPool("Default", { cluster: Cluster }).pipe(
 *   Layer.provide(State),
 * );
 * ```
 *
 * @layer
 * @provides Workerd.ClusterBucket
 * @product Kubernetes
 */
export const RustfsBucket = (
  id: string,
  props: RustfsBucketProps,
): Layer.Layer<ClusterBucket, never, Providers | Kubernetes.Providers> =>
  Layer.effect(
    ClusterBucket,
    Effect.gen(function* () {
      if (globalThis.__ALCHEMY_RUNTIME__) {
        return { url: "", environment: {} };
      }
      return yield* declareRustfsBucket(id, props);
    }),
  ) as Layer.Layer<ClusterBucket, never, Providers | Kubernetes.Providers>;

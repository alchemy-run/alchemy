import * as Docker from "@alchemy.run/docker";
import type { Input } from "alchemy/Input";
import * as Output from "alchemy/Output";
import { Random } from "alchemy/Random";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import { ClusterBucket, type ClusterBucketShape } from "../Host.ts";
import type { Providers } from "../Providers.ts";

/** The RustFS release a `RustfsBucket` runs. */
export const DEFAULT_RUSTFS_IMAGE = "rustfs/rustfs:1.0.6";

export interface RustfsBucketProps {
  /**
   * The RustFS image to run.
   * @default "rustfs/rustfs:1.0.6"
   */
  image?: string;
  /**
   * The overlay network the store is on, which a pool's nodes join to
   * reach it: a `Docker.Network`, or `{ name }` of one.
   * @default an overlay network of the bucket's own
   */
  network?: { name: Input<string> } | Effect.Effect<{ name: Input<string> }, never, any>;
  /**
   * The Docker engine the store runs on: a context name, a
   * `Docker.Context`, or a `Docker.Swarm`.
   * @default the current Docker context
   */
  context?: Docker.Docker.EngineRef;
}

/** A bucket on a Docker network, with the network a pool joins to reach it. */
export interface RustfsBucketShape extends ClusterBucketShape {
  readonly network: { readonly name: Input<string> };
}

/**
 * Declares a RustFS service with a volume for its data, and resolves to
 * the bucket a pool's nodes keep their cluster's state in.
 * @internal
 */
export const declareRustfsBucket = (id: string, props: RustfsBucketProps = {}) =>
  Effect.gen(function* () {
    const context = props.context === undefined ? {} : { context: props.context };
    const password = yield* Random(`${id}Password`, { bytes: 24 }) as unknown as Effect.Effect<
      Random,
      never,
      Providers
    >;
    const network =
      props.network === undefined
        ? yield* Docker.Network(`${id}Network`, { driver: "overlay", ...context })
        : Effect.isEffect(props.network)
          ? yield* props.network
          : props.network;
    const volumeContext = Docker.dockerEngineContextName(props.context);
    const data = yield* Docker.Volume(
      `${id}Data`,
      volumeContext === undefined ? {} : { context: volumeContext },
    );
    // Unique on the network, which other stores may share.
    const alias = `${id.toLowerCase().replace(/[^a-z0-9-]+/g, "-")}-store`;
    const store = yield* Docker.Service(`${id}Store`, {
      image: props.image ?? DEFAULT_RUSTFS_IMAGE,
      ...context,
      environment: {
        RUSTFS_ACCESS_KEY: "workerd",
        RUSTFS_SECRET_KEY: password.text,
        // Serve only the S3 API, and do not look for updates.
        RUSTFS_CONSOLE_ENABLE: "false",
        RUSTFS_CHECK_UPDATE: "false",
      },
      volumes: [{ hostPath: data.name, containerPath: "/data" }],
      networks: [{ name: network.name as string, aliases: [alias] }],
      replicas: 1,
    });
    return {
      // Ordered after the service: nodes start once the store exists.
      url: store.name.pipe(Output.map(() => "s3://cluster")),
      environment: {
        AWS_ENDPOINT_URL: `http://${alias}:9000`,
        AWS_REGION: "us-east-1",
        AWS_ACCESS_KEY_ID: "workerd",
        AWS_SECRET_ACCESS_KEY: password.text,
        // The store starts with no bucket: the first node creates it.
        WORKERD_CLUSTER_BUCKET_CREATE: "1",
      },
      network: { name: network.name },
    } satisfies RustfsBucketShape;
  });

/**
 * A cluster bucket on the Docker swarm itself: a RustFS service, with a
 * volume for its data, on an overlay network the pool's nodes join.
 * `WorkerdDocker.SwarmPool` declares one of its own when it is given no
 * bucket, so declare this only to share one store between pools.
 *
 * The store is one task with one volume. It has no redundancy: losing the
 * volume loses the cluster's state, and the cluster is unavailable while
 * the task restarts. Use it on one machine; give a swarm of several an R2
 * or S3 bucket.
 *
 * ### Sharing a store between pools
 * **Example:** Two pools, one store
 * ```typescript
 * const State = WorkerdDocker.RustfsBucket("State");
 *
 * export const Default = WorkerdDocker.SwarmPool("Default").pipe(Layer.provide(State));
 * export const Media = WorkerdDocker.SwarmPool("Media").pipe(Layer.provide(State));
 * ```
 *
 * @layer
 * @provides Workerd.ClusterBucket
 * @product Docker
 */
export const RustfsBucket = (
  id: string,
  props: RustfsBucketProps = {},
): Layer.Layer<ClusterBucket, never, Providers | Docker.Providers> =>
  Layer.effect(
    ClusterBucket,
    Effect.gen(function* () {
      if (globalThis.__ALCHEMY_RUNTIME__) {
        return { url: "", environment: {} };
      }
      return yield* declareRustfsBucket(id, props);
    }),
  ) as Layer.Layer<ClusterBucket, never, Providers | Docker.Providers>;

/** The password a store's nodes sign in with, for a pool that deploys it as a secret. */
export type RustfsPassword = Redacted.Redacted<string>;

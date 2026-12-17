import * as Docker from "@alchemy.run/docker";
import type { Input } from "alchemy/Input";
import * as Output from "alchemy/Output";
import { Random } from "alchemy/Random";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import { ClusterBucket, type ClusterBucketShape } from "../Host.ts";
import type { Providers } from "../Providers.ts";

/** The Versity S3 Gateway release a `VersityBucket` runs. */
export const DEFAULT_VERSITY_IMAGE = "versity/versitygw:v1.11.0";

export interface VersityBucketProps {
  /**
   * The Versity S3 Gateway image to run.
   * @default "versity/versitygw:v1.11.0"
   */
  image?: string;
  /**
   * The overlay network the store is on, which a pool's nodes join to
   * reach it: a `Docker.Network`, or `{ name }` of one.
   * @default an overlay network of the bucket's own
   */
  network?:
    | { name: Input<string> }
    | Effect.Effect<{ name: Input<string> }, never, Docker.Providers>;
  /**
   * The Docker engine the store runs on: a context name, a
   * `Docker.Context`, or a `Docker.Swarm`.
   * @default the current Docker context
   */
  context?: Docker.Docker.EngineRef;
}

/** A bucket on a Docker network, with the network a pool joins to reach it. */
export interface VersityBucketShape extends ClusterBucketShape {
  readonly network: { readonly name: Input<string> };
}

/**
 * Declares a Versity S3 Gateway service with a volume for its data, and resolves to
 * the bucket a pool's nodes keep their cluster's state in.
 * @internal
 */
export const declareVersityBucket = (id: string, props: VersityBucketProps = {}) =>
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
      image: props.image ?? DEFAULT_VERSITY_IMAGE,
      ...context,
      // Each object is a file of the volume.
      command: ["posix", "/data"],
      environment: {
        ROOT_ACCESS_KEY: "workerd",
        ROOT_SECRET_KEY: password.text,
        VGW_PORT: ":9000",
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
    } satisfies VersityBucketShape;
  });

/**
 * A cluster bucket on the Docker swarm itself: a Versity S3 Gateway service, with a
 * volume for its data, on an overlay network the pool's nodes join.
 * Provide it to a `WorkerdDocker.SwarmPool`; pools given the same one share
 * the store, each under its own name.
 *
 * The store is one task with one volume. It has no redundancy: losing the
 * volume loses the cluster's state, and the cluster is unavailable while
 * the task restarts. Use it on one machine; give a swarm of several an R2
 * or S3 bucket.
 *
 * ### Running a store on the swarm
 * **Example:** Two pools, one store
 * ```typescript
 * const State = WorkerdDocker.VersityBucket("State");
 *
 * export const Default = WorkerdDocker.SwarmPool("Default").pipe(Layer.provide(State));
 * export const Media = WorkerdDocker.SwarmPool("Media").pipe(Layer.provide(State));
 * ```
 *
 * @layer
 * @provides Workerd.ClusterBucket
 * @product Docker
 */
export const VersityBucket = (
  id: string,
  props: VersityBucketProps = {},
): Layer.Layer<ClusterBucket, never, Providers | Docker.Providers> =>
  Layer.effect(
    ClusterBucket,
    Effect.gen(function* () {
      if (globalThis.__ALCHEMY_RUNTIME__) {
        return { url: "", environment: {} };
      }
      return yield* declareVersityBucket(id, props);
    }),
  ) as Layer.Layer<ClusterBucket, never, Providers | Docker.Providers>;

/** The password a store's nodes sign in with, for a pool that deploys it as a secret. */
export type RustfsPassword = Redacted.Redacted<string>;

import type * as GCP from "@alchemy.run/gcp/Providers";
import * as Storage from "@alchemy.run/gcp/Storage";
import type { Input } from "alchemy/Input";
import * as Output from "alchemy/Output";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { ClusterBucket, type ClusterBucketShape } from "../Host.ts";

export interface GcsBucketProps {
  /**
   * The location of the bucket: the region the pool's nodes run in.
   * @default "US"
   */
  location?: string;
  /**
   * Delete every object when the bucket is destroyed. Without it, a bucket
   * that holds a cluster's state refuses to be deleted.
   * @default false
   */
  forceDestroy?: boolean;
}

/** A Cloud Storage bucket, with the name a pool grants its nodes access to. */
export interface GcsBucketShape extends ClusterBucketShape {
  readonly bucketName: Input<string>;
}

export const declareGcsBucket = (id: string, props: GcsBucketProps = {}) =>
  Effect.gen(function* () {
    const bucket = yield* Storage.Bucket(id, {
      ...(props.location === undefined ? {} : { location: props.location }),
      forceDestroy: props.forceDestroy ?? false,
      uniformBucketLevelAccess: true,
    });
    return {
      url: bucket.bucketName.pipe(Output.map((name) => `gs://${name}`)),
      // No keys: the nodes sign in as their service account, which the
      // pool grants the bucket.
      environment: {},
      bucketName: bucket.bucketName,
    } satisfies GcsBucketShape;
  });

/**
 * A cluster bucket on Google Cloud Storage. Provide it to a
 * `WorkerdGCP.ComputeEnginePool`; pools given the same one share the
 * bucket, each under its own name.
 *
 * The nodes of a `WorkerdGCP.ComputeEnginePool` are granted the bucket
 * through their service account, so no key is created.
 *
 * ### Declaring the cluster's bucket
 * **Example:** A pool and its bucket
 * ```typescript
 * export const Bucket = WorkerdGCP.GcsBucket("State", { location: "us-central1" });
 *
 * export const Default = WorkerdGCP.ComputeEnginePool("Default").pipe(Layer.provide(Bucket));
 * ```
 *
 * @layer
 * @provides Workerd.ClusterBucket
 * @product GCP
 */
export const GcsBucket = (
  id: string,
  props: GcsBucketProps = {},
): Layer.Layer<ClusterBucket, never, GCP.Providers> =>
  Layer.effect(
    ClusterBucket,
    Effect.gen(function* () {
      if (globalThis.__ALCHEMY_RUNTIME__) {
        return { url: "", environment: {} } as ClusterBucketShape;
      }
      return yield* declareGcsBucket(id, props);
    }),
  );

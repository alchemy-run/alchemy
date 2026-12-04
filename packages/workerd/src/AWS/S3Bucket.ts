import { AWSEnvironment } from "@alchemy.run/aws/Environment";
import * as S3 from "@alchemy.run/aws/S3";
import type { Input } from "alchemy/Input";
import * as Output from "alchemy/Output";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { ClusterBucket, type ClusterBucketShape } from "../Host.ts";

export interface S3BucketProps {
  /**
   * Delete every object when the bucket is destroyed. Without it, a bucket
   * that holds a cluster's state refuses to be deleted.
   * @default false
   */
  forceDestroy?: boolean;
}

/** An S3 bucket, with the ARN a pool grants its nodes access to. */
export interface S3BucketShape extends ClusterBucketShape {
  readonly bucketArn: Input<string>;
}

/**
 * Declares an S3 bucket and resolves to the bucket a pool's nodes keep
 * their cluster's state in.
 * @internal
 */
export const declareS3Bucket = (id: string, props: S3BucketProps = {}) =>
  Effect.gen(function* () {
    const { region } = yield* AWSEnvironment.current;
    const bucket = yield* S3.Bucket(id, { forceDestroy: props.forceDestroy ?? false });
    return {
      url: bucket.bucketName.pipe(Output.map((name) => `s3://${name}`)),
      // No keys: the nodes sign in as their task's role, which the pool
      // grants the bucket.
      environment: { AWS_REGION: region },
      bucketArn: bucket.bucketArn,
    } satisfies S3BucketShape;
  });

/**
 * A cluster bucket on Amazon S3. `WorkerdAWS.EcsPool` declares one of its
 * own when it is given no bucket, so declare this only to share one bucket
 * between pools. Each pool keeps its cluster's keys under its own name.
 *
 * The nodes of a `WorkerdAWS.EcsPool` are granted the bucket through their
 * task role, so no access key is created.
 *
 * ### Sharing a bucket between pools
 * **Example:** Two pools, one bucket
 * ```typescript
 * const State = WorkerdAWS.S3Bucket("State");
 *
 * export const Default = WorkerdAWS.EcsPool("Default").pipe(Layer.provide(State));
 * export const Media = WorkerdAWS.EcsPool("Media").pipe(Layer.provide(State));
 * ```
 *
 * @layer
 * @provides Workerd.ClusterBucket
 * @product AWS
 */
export const S3Bucket = (id: string, props: S3BucketProps = {}) =>
  Layer.effect(
    ClusterBucket,
    Effect.gen(function* () {
      if (globalThis.__ALCHEMY_RUNTIME__) {
        return { url: "", environment: {} } as ClusterBucketShape;
      }
      return yield* declareS3Bucket(id, props);
    }),
  );

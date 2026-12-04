import type { Input } from "alchemy/Input";
import * as Layer from "effect/Layer";
import type * as Redacted from "effect/Redacted";
import { ClusterBucket } from "./Host.ts";

export interface ExternalBucketProps {
  /**
   * The bucket, and a prefix inside it when it holds other data:
   * `s3://bucket` for Amazon S3, R2 or another S3-compatible store, or
   * `gs://bucket` for Google Cloud Storage. Each pool keeps its cluster's
   * keys under its own name inside it, so pools can share a bucket.
   */
  url: Input<string>;
  /**
   * The store's endpoint, for an S3-compatible store that is not Amazon
   * S3: `https://<account>.r2.cloudflarestorage.com` for R2.
   */
  endpoint?: Input<string>;
  /**
   * The store's region: `auto` for R2.
   * @default "us-east-1"
   */
  region?: Input<string>;
  /**
   * An access key the nodes sign in with. Leave it out on a host whose
   * nodes have an identity of their own that was granted the bucket: an ECS
   * task role, EKS Pod Identity, or a Google service account.
   */
  accessKeyId?: Input<string>;
  /** The secret of {@link accessKeyId}. */
  secretAccessKey?: Input<Redacted.Redacted<string>>;
}

/**
 * A cluster bucket that exists already: an S3, R2 or Google Cloud Storage
 * bucket named by its URL. Provide it to a pool to keep the cluster's state
 * there, in place of the bucket the pool's host declares by default.
 *
 * The store must refuse a write whose key exists or changed since it was
 * read, and list a key as soon as it is written. S3, R2 and Google Cloud
 * Storage do; a node tests its bucket when it starts, and exits if it
 * doesn't.
 *
 * Whoever holds the bucket's credentials controls the cluster: they can
 * read and change every Durable Object. Give the nodes a credential that
 * reaches this bucket, or this prefix, and nothing else.
 *
 * ### Using a bucket you already have
 * **Example:** An R2 bucket, with an R2 API token
 * ```typescript
 * const State = Workerd.ExternalBucket({
 *   url: "s3://my-cluster",
 *   endpoint: Config.String("R2_ENDPOINT"),
 *   region: "auto",
 *   accessKeyId: Config.String("R2_ACCESS_KEY_ID"),
 *   secretAccessKey: Config.Redacted("R2_SECRET_ACCESS_KEY"),
 * });
 *
 * export const Default = WorkerdDocker.SwarmPool("Default", { replicas: 3 }).pipe(
 *   Layer.provide(State),
 * );
 * ```
 *
 * **Example:** A Google Cloud Storage bucket the nodes' service account can write
 * ```typescript
 * const State = Workerd.ExternalBucket({ url: "gs://my-cluster" });
 * ```
 *
 * @layer
 * @provides Workerd.ClusterBucket
 */
export const ExternalBucket = (props: ExternalBucketProps): Layer.Layer<ClusterBucket> =>
  Layer.succeed(ClusterBucket, {
    url: props.url,
    environment: {
      ...(props.endpoint === undefined ? {} : { AWS_ENDPOINT_URL: props.endpoint }),
      ...(props.region === undefined ? {} : { AWS_REGION: props.region }),
      ...(props.accessKeyId === undefined ? {} : { AWS_ACCESS_KEY_ID: props.accessKeyId }),
      ...(props.secretAccessKey === undefined
        ? {}
        : { AWS_SECRET_ACCESS_KEY: props.secretAccessKey }),
    },
  });

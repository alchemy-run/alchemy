/**
 * The services a pool Layer gives the Workers it hosts, and the ones a pool
 * needs from the cloud it runs on.
 *
 * @module
 */
import type { Input } from "alchemy/Input";
import * as Context from "effect/Context";
import type * as Effect from "effect/Effect";
import type * as Redacted from "effect/Redacted";
import type { Worker } from "./Worker.ts";

/** Where a pool puts a Worker it hosts, bound onto the Worker. */
export interface HostedWorker {
  /** The name of the pool. */
  readonly pool: string;
  /** The Worker's name on the pool: its service name. */
  readonly name: string;
  /** The port its HTTP socket listens on, on every node. */
  readonly port: number;
  /** Where callers reach the Worker. */
  readonly url: string;
  /**
   * What the pool's host routes the Worker's socket by, when its nodes
   * need to know: a target group's ARN, a published port.
   */
  readonly route?: Record<string, string> | undefined;
}

/**
 * What a pool Layer gives the Effect it is provided to: a way to run a
 * `Workerd.Worker` on the pool's nodes. Provide a pool to each Worker's
 * Effect; every Worker given the same pool runs on the same nodes.
 */
export class PoolHost extends Context.Service<
  PoolHost,
  {
    /** The pool's logical id. */
    readonly id: string;
    /** Host `worker` on the pool's nodes. */
    readonly host: (worker: Worker) => Effect.Effect<void>;
    /**
     * Where a Worker declared as `logicalId` is on the pool, without
     * declaring it: its name there, and the address callers reach it at.
     * Both are known before the Worker exists, so what reads them doesn't
     * wait for it.
     */
    readonly locate: (
      logicalId: string,
      props?: { name?: string; port?: number },
    ) => Effect.Effect<{ readonly name: string; readonly url: Input<string> }>;
  }
>()("Workerd.PoolHost") {}

/** The object store bucket a pool's nodes keep the cluster's state in. */
export interface ClusterBucketShape {
  /**
   * The bucket, and a prefix inside it when it is shared with other data:
   * `s3://bucket` for Amazon S3, R2 or another S3-compatible store, or
   * `gs://bucket` for Google Cloud Storage. Each pool keeps its cluster's
   * keys under its own name inside it.
   */
  readonly url: Input<string>;
  /**
   * What a node's environment needs to reach the bucket: `AWS_ENDPOINT_URL`
   * and `AWS_REGION` for an S3-compatible store, and `AWS_ACCESS_KEY_ID`
   * and `AWS_SECRET_ACCESS_KEY` on a host whose nodes have no identity of
   * their own to be granted access.
   */
  readonly environment: Record<string, Input<string | Redacted.Redacted<string>>>;
  /**
   * Whether the machine running the deploy can reach the bucket with what
   * `environment` holds: a public endpoint and keys. A Worker published as
   * a named deployment needs it.
   */
  readonly publishable?: boolean | undefined;
}

/**
 * The bucket a pool's nodes share. Instances that share a bucket and a key
 * form a cluster: each Durable Object runs on one of them, and a write is
 * acknowledged once the bucket holds it. Provide a bucket Layer to the pool:
 * one its host runs (`WorkerdDocker.VersityBucket`, `WorkerdAWS.S3Bucket`), or
 * `Workerd.ExternalBucket` for one that exists already.
 */
export class ClusterBucket extends Context.Service<ClusterBucket, ClusterBucketShape>()(
  "Workerd.ClusterBucket",
) {}

import * as Binding from "alchemy/Binding";
import * as Output from "alchemy/Output";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import type { Runtime } from "../BedrockAgentCore/Runtime.ts";
import type { Bucket } from "./Bucket.ts";

/**
 * Options for {@link MountBucket}.
 */
export interface MountBucketOptions {
  /**
   * Where the bucket appears in each session: one directory under `/mnt/`,
   * such as `/mnt/data`.
   */
  path: string;
  /**
   * The key prefix that is mounted. `{runtimeSessionId}` in it becomes the
   * session's id, so each session sees only its own folder.
   * @default the whole bucket
   */
  prefix?: string;
  /**
   * Mount read-only: the role is granted `s3:ListBucket` and `s3:GetObject`
   * only.
   * @default false
   */
  readOnly?: boolean;
}

/**
 * The runtime view of a mounted bucket.
 */
export interface MountedBucket {
  /** The local mount path (same value as {@link MountBucketOptions.path}). */
  path: string;
}

/**
 * Mount an S3 bucket in each session of the AgentCore Runtime the code
 * deploys to. AgentCore runs Mountpoint for Amazon S3 for you: a file can
 * be read, written whole, replaced and deleted, but not edited in place,
 * appended to or renamed, so tools that rewrite files (git, package
 * managers) don't work on it.
 *
 * `yield* S3.MountBucket(bucket, { path, prefix })` binds an
 * `s3BucketMount` onto the runtime and grants its role `s3:ListBucket` on
 * the bucket and the object actions under the prefix. Bucket mounts need
 * platform version `"V2"`, which a runtime with mounts uses unless told
 * otherwise, and work in either network mode.
 *
 * Provide `S3.MountBucketLive` to satisfy the binding.
 *
 * ### Mounting in AgentCore
 * **Example:** A folder of its own for each session
 * ```typescript
 * const mounted = yield* AWS.S3.MountBucket(bucket, {
 *   path: "/mnt/data",
 *   prefix: "sessions/{runtimeSessionId}/",
 * });
 * ```
 *
 * @binding
 */
export interface MountBucket extends Binding.Service<
  MountBucket,
  "AWS.S3.MountBucket",
  (bucket: Bucket, options: MountBucketOptions) => Effect.Effect<MountedBucket>
> {}
export const MountBucket = Binding.Service<MountBucket>("AWS.S3.MountBucket", { local: true });

const isAgentRuntime = (value: unknown): value is Runtime =>
  typeof value === "object" &&
  value !== null &&
  (value as { Type?: string }).Type === "AWS.BedrockAgentCore.Runtime";

/**
 * Implementation of the {@link MountBucket} binding: at deploy time it binds
 * the mount and its grants onto the AgentCore Runtime; at run time it
 * returns the mount path.
 */
export const MountBucketLive = Layer.succeed(
  MountBucket,
  Effect.fn(function* (bucket: Bucket, options: MountBucketOptions) {
    if (!globalThis.__ALCHEMY_RUNTIME__) {
      const host = yield* Binding.Host;
      if (!isAgentRuntime(host)) {
        return yield* Effect.die(
          new Error(
            `AWS.S3.MountBucket(${bucket.LogicalId}): unsupported host ${(host as { Type?: string } | undefined)?.Type} — bucket mounts are supported on AWS.BedrockAgentCore.Runtime`,
          ),
        );
      }
      // The session id is only known when a session starts: grant every one.
      const keys = (options.prefix ?? "").replaceAll("{runtimeSessionId}", "*");
      yield* host.bind`Allow(${host}, AWS.S3.MountBucket(${bucket}))`({
        policyStatements: [
          {
            Effect: "Allow" as const,
            Action: ["s3:ListBucket"],
            Resource: [bucket.bucketArn],
            ...(keys === "" ? {} : { Condition: { StringLike: { "s3:prefix": [`${keys}*`] } } }),
          },
          {
            Effect: "Allow" as const,
            Action: options.readOnly
              ? ["s3:GetObject"]
              : ["s3:GetObject", "s3:PutObject", "s3:AbortMultipartUpload", "s3:DeleteObject"],
            Resource: [Output.map(bucket.bucketArn, (arn) => `${arn}/${keys}*`)],
          },
        ],
        filesystemConfigurations: [
          {
            s3BucketMount: {
              bucket: bucket.bucketName,
              mountPath: options.path,
              prefix: options.prefix,
            },
          },
        ],
      });
    }
    return { path: options.path };
  }),
);

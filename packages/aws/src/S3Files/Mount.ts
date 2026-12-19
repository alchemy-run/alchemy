import * as Binding from "alchemy/Binding";
import * as Output from "alchemy/Output";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import type { Runtime } from "../BedrockAgentCore/Runtime.ts";
import type { AccessPoint } from "./AccessPoint.ts";

/**
 * Options for {@link Mount}.
 */
export interface MountOptions {
  /**
   * Where the file system appears in each session: one directory under
   * `/mnt/`, such as `/mnt/data`.
   */
  path: string;
  /**
   * Mount read-only: the role is granted `s3files:ClientMount` only.
   * @default false
   */
  readOnly?: boolean;
}

/**
 * The runtime view of a mounted S3 Files file system.
 */
export interface MountedFileSystem {
  /** The local mount path (same value as {@link MountOptions.path}). */
  path: string;
}

/**
 * Mount an S3 Files access point in each session of the AgentCore Runtime
 * the code deploys to: a POSIX file system whose files are also objects in
 * the file system's bucket.
 *
 * `yield* S3Files.Mount(accessPoint, { path: "/mnt/data" })` binds a
 * `filesystemConfigurations` entry onto the runtime and grants its role the
 * client actions of both network modes. Every session's microVM mounts the
 * same file system. A runtime in `PUBLIC` network mode (the default) mounts
 * it through the regional endpoint, with no VPC and no mount target; that
 * mode is in Preview and needs platform version `"V2"`, which a runtime with
 * mounts uses unless told otherwise.
 *
 * Provide `S3Files.MountLive` to satisfy the binding.
 *
 * ### Mounting in AgentCore
 * **Example:** Mount an access point in each session
 * ```typescript
 * const mounted = yield* AWS.S3Files.Mount(accessPoint, { path: "/mnt/data" });
 * ```
 *
 * @binding
 */
export interface Mount extends Binding.Service<
  Mount,
  "AWS.S3Files.Mount",
  (target: AccessPoint, options: MountOptions) => Effect.Effect<MountedFileSystem>
> {}
export const Mount = Binding.Service<Mount>("AWS.S3Files.Mount", { local: true });

const isAgentRuntime = (value: unknown): value is Runtime =>
  typeof value === "object" &&
  value !== null &&
  (value as { Type?: string }).Type === "AWS.BedrockAgentCore.Runtime";

/**
 * Implementation of the {@link Mount} binding: at deploy time it binds the
 * mount and its grants onto the AgentCore Runtime; at run time it returns
 * the mount path.
 */
export const MountLive = Layer.succeed(
  Mount,
  Effect.fn(function* (target: AccessPoint, options: MountOptions) {
    if (!globalThis.__ALCHEMY_RUNTIME__) {
      const host = yield* Binding.Host;
      if (!isAgentRuntime(host)) {
        return yield* Effect.die(
          new Error(
            `AWS.S3Files.Mount(${target.LogicalId}): unsupported host ${(host as { Type?: string } | undefined)?.Type} — S3 Files mounts are supported on AWS.BedrockAgentCore.Runtime`,
          ),
        );
      }
      const actions = options.readOnly
        ? ["s3files:ClientMount"]
        : ["s3files:ClientMount", "s3files:ClientWrite"];
      const fileSystemArn = Output.map(target.accessPointArn, (arn) =>
        arn.replace(/\/access-point\/.*$/, ""),
      );
      yield* host.bind`Allow(${host}, AWS.S3Files.Mount(${target}))`({
        policyStatements: [
          {
            Effect: "Allow" as const,
            Action: [...actions, "s3files:GetAccessPoint"],
            Resource: [fileSystemArn, target.accessPointArn],
            Condition: {
              StringEquals: { "s3files:AccessPointArn": target.accessPointArn },
            },
          },
          {
            // PUBLIC mode mounts through the regional endpoint: a mount
            // session, then the endpoint's own client actions.
            Effect: "Allow" as const,
            Action: [
              "s3files:CreateMountSession",
              ...actions.map((action) => action.replace("s3files:", "s3files-endpoint:")),
            ],
            Resource: [fileSystemArn],
          },
        ],
        filesystemConfigurations: [
          {
            s3FilesAccessPoint: {
              accessPointArn: target.accessPointArn,
              mountPath: options.path,
            },
          },
        ],
      });
    }
    return { path: options.path };
  }),
);

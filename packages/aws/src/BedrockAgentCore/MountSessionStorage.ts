import * as Binding from "alchemy/Binding";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import type { Runtime } from "./Runtime.ts";

/**
 * Options for {@link MountSessionStorage}.
 */
export interface MountSessionStorageOptions {
  /**
   * Where the disk appears in each session: one directory under `/mnt/`,
   * such as `/mnt/workspace`.
   */
  path: string;
}

/**
 * The runtime view of a session's storage.
 */
export interface MountedSessionStorage {
  /** The local mount path (same value as {@link MountSessionStorageOptions.path}). */
  path: string;
}

/**
 * Give each session of the AgentCore Runtime the code deploys to a disk of
 * its own (AgentCore's session storage, in Preview). It keeps the session's
 * files while its microVM stops and resumes, and nothing else sees them.
 * AgentCore resets it when the session goes 14 days without a call, and on
 * every new runtime version: any deploy that changes the program, its
 * bindings or the runtime's settings.
 *
 * `yield* AgentCore.MountSessionStorage({ path })` binds a `sessionStorage`
 * mount onto the runtime. It needs platform version `"V2"`, which a runtime
 * with mounts uses unless told otherwise. It grants nothing: AgentCore
 * owns the disk.
 *
 * Provide `AgentCore.MountSessionStorageLive` to satisfy the binding.
 *
 * ### Mounting in AgentCore
 * **Example:** A disk for each session
 * ```typescript
 * const { path } = yield* AWS.BedrockAgentCore.MountSessionStorage({ path: "/mnt/workspace" });
 * ```
 *
 * @binding
 */
export interface MountSessionStorage extends Binding.Service<
  MountSessionStorage,
  "AWS.BedrockAgentCore.MountSessionStorage",
  (options: MountSessionStorageOptions) => Effect.Effect<MountedSessionStorage>
> {}
export const MountSessionStorage = Binding.Service<MountSessionStorage>(
  "AWS.BedrockAgentCore.MountSessionStorage",
  { local: true },
);

const isAgentRuntime = (value: unknown): value is Runtime =>
  typeof value === "object" &&
  value !== null &&
  (value as { Type?: string }).Type === "AWS.BedrockAgentCore.Runtime";

/**
 * Implementation of the {@link MountSessionStorage} binding: at deploy time
 * it binds the mount onto the AgentCore Runtime; at run time it returns the
 * mount path.
 */
export const MountSessionStorageLive = Layer.succeed(
  MountSessionStorage,
  Effect.fn(function* (options: MountSessionStorageOptions) {
    if (!globalThis.__ALCHEMY_RUNTIME__) {
      const host = yield* Binding.Host;
      if (!isAgentRuntime(host)) {
        return yield* Effect.die(
          new Error(
            `AWS.BedrockAgentCore.MountSessionStorage: unsupported host ${(host as { Type?: string } | undefined)?.Type} — session storage exists on AWS.BedrockAgentCore.Runtime only`,
          ),
        );
      }
      yield* host.bind`AWS.BedrockAgentCore.MountSessionStorage(${host})`({
        filesystemConfigurations: [{ sessionStorage: { mountPath: options.path } }],
      });
    }
    return { path: options.path };
  }),
);

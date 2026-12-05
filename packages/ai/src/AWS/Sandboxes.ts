/**
 * `AI.Sandboxes` on Amazon Bedrock AgentCore Runtime.
 *
 * @module
 */
import * as AgentCore from "@alchemy.run/aws/BedrockAgentCore";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { Sandboxes as SandboxesService } from "../Sandbox.ts";
import { containerOf } from "./internal.ts";

/**
 * The runtime session of a sandbox key. A session id is at least 33
 * characters, and a key may be one.
 */
const sessionOf = (key: string) => `alchemy-sandbox-${key}-`.padEnd(33, "0");

/** Options of {@link Sandboxes}. */
export interface SandboxesOptions {
  /**
   * Whether the runtime keeps a session's working directory across its
   * containers, which it does when it mounts session storage there
   * (`filesystemConfigurations: [{ sessionStorage: { mountPath:
   * "/mnt/workspace" } }]`). `suspend` then stops the session and keeps its
   * files, and `remove` empties the directory first.
   *
   * @default false
   */
  readonly persistent?: boolean;
}

/**
 * Run a harness's sandboxes on an Amazon Bedrock AgentCore Runtime: each is
 * one session of the runtime, a microVM of its own started from the
 * runtime's image the first time it is used. The host is granted
 * `bedrock-agentcore:InvokeAgentRuntimeCommand` and `StopRuntimeSession` on
 * the runtime, and signs with its own role: there is no key.
 *
 * The image must keep a server on port 8080 that answers the runtime's
 * health check, as `AWS.Bedrock.ToolRunner`'s does. A command runs as the
 * container's user, with the permissions of the role the runtime runs as.
 *
 * A sandbox's files live in its container. One left idle is ended by the
 * runtime after its idle timeout, and the next `open` starts an empty one.
 * To keep them, mount session storage on the runtime's working directory
 * and say `persistent: true`: `suspend` then stops the session, which stops
 * paying for it, and its files are there when it is opened again. A started
 * command's output is followed over one request and takes no input, so it
 * suits a harness that only reads what its command prints.
 *
 * **Example:** Sandboxes on a runtime
 * ```typescript
 * import * as AIAWS from "@alchemy.run/ai/AWS";
 * import * as AWS from "@alchemy.run/aws";
 *
 * const Base = AWS.Bedrock.ToolRunner("Base", { packages: ["git", "nodejs", "npm"] });
 *
 * export const Sandbox = AIAWS.Sandboxes(Base);
 * ```
 *
 * **Example:** Sandboxes that keep their files while suspended
 * ```typescript
 * import * as AIAWS from "@alchemy.run/ai/AWS";
 * import * as AWS from "@alchemy.run/aws";
 *
 * const Base = AWS.Bedrock.ToolRunner("Base", {
 *   filesystemConfigurations: [{ sessionStorage: { mountPath: "/mnt/workspace" } }],
 * });
 *
 * export const Sandbox = AIAWS.Sandboxes(Base, { persistent: true });
 * ```
 *
 * @layer
 * @provides AI.Sandboxes
 * @peer @alchemy.run/aws
 */
export const Sandboxes = <E, R>(
  runtime: Effect.Effect<AgentCore.Runtime, E, R>,
  options: SandboxesOptions = {},
) =>
  Layer.effect(
    SandboxesService,
    Effect.gen(function* () {
      const resolved = yield* runtime;
      const command = yield* AgentCore.InvokeAgentRuntimeCommand(resolved);
      const stop = yield* AgentCore.StopRuntimeSession(resolved);
      const end = (key: string) =>
        stop({ runtimeSessionId: sessionOf(key) }).pipe(
          // A session that never started, or already ended, is gone.
          Effect.catchTag("ResourceNotFoundException", () => Effect.void),
        );
      return {
        open: (key) => Effect.succeed(containerOf(command, sessionOf(key))),
        // Without storage, stopping a session would take its files with it.
        suspend: (key) => (options.persistent === true ? end(key) : Effect.void),
        remove: (key) =>
          options.persistent === true
            ? // The storage outlives the session: what is in it goes first.
              containerOf(command, sessionOf(key))
                .exec("find . -mindepth 1 -delete")
                .pipe(Effect.andThen(end(key)))
            : end(key),
      };
    }),
  ).pipe(
    Layer.provide(
      Layer.mergeAll(AgentCore.InvokeAgentRuntimeCommandHttp, AgentCore.StopRuntimeSessionHttp),
    ),
  );

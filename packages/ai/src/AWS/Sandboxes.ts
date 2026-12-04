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
 * A sandbox has no pause. One left idle is ended by the runtime after its
 * idle timeout, and its files go with it unless the runtime mounts storage:
 * the next `open` starts an empty one. A started command's output is
 * followed over one request and takes no input, so it suits a harness that
 * only reads what its command prints.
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
 * @layer
 * @provides AI.Sandboxes
 * @peer @alchemy.run/aws
 */
export const Sandboxes = <E, R>(runtime: Effect.Effect<AgentCore.Runtime, E, R>) =>
  Layer.effect(
    SandboxesService,
    Effect.gen(function* () {
      const resolved = yield* runtime;
      const command = yield* AgentCore.InvokeAgentRuntimeCommand(resolved);
      const stop = yield* AgentCore.StopRuntimeSession(resolved);
      return {
        open: (key) => Effect.succeed(containerOf(command, sessionOf(key))),
        // A session has no pause: the runtime ends it once it is idle.
        suspend: () => Effect.void,
        remove: (key) =>
          stop({ runtimeSessionId: sessionOf(key) }).pipe(
            // A session that never started, or already ended, is gone.
            Effect.catchTag("ResourceNotFoundException", () => Effect.void),
          ),
      };
    }),
  ).pipe(
    Layer.provide(
      Layer.mergeAll(AgentCore.InvokeAgentRuntimeCommandHttp, AgentCore.StopRuntimeSessionHttp),
    ),
  );

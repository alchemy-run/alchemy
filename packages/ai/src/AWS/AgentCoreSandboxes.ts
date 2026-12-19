/**
 * `AI.Sandboxes` on Amazon Bedrock AgentCore Runtime.
 *
 * @module
 */
import * as AgentCore from "@alchemy.run/aws/BedrockAgentCore";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { mountWorkspaces, openWorkspace, removeWorkspace } from "../internal/workspaces.ts";
import { Sandboxes as SandboxesService } from "../Sandbox.ts";
import { runtimeSessionSandbox } from "./internal/RuntimeSession.ts";

const USE = { platform: "AIAWS.AgentCoreSandboxes" };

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
 * Where a sandbox's files live is the `AI.Workspaces` it is given, which
 * mounts on the runtime. With `AI.EphemeralWorkspaces` they live in the
 * session's container: one left idle is ended by the runtime after its idle
 * timeout, and the next `open` starts an empty one. With one that lasts
 * (`AIAWS.AgentCoreWorkspaces`, `AIAWS.EfsWorkspaces`), `suspend` stops the
 * session, which stops paying for it, and its files are there when it is
 * opened again. A started command's output is followed over one request and
 * takes no input, so it suits a harness that only reads what its command
 * prints.
 *
 * **Example:** Sandboxes on a runtime
 * ```typescript
 * import * as AI from "@alchemy.run/ai";
 * import * as AIAWS from "@alchemy.run/ai/AWS";
 * import * as AWS from "@alchemy.run/aws";
 * import * as Layer from "effect/Layer";
 *
 * const Base = AWS.Bedrock.ToolRunner("Base", { packages: ["git", "nodejs", "npm"] });
 *
 * export const Sandbox = AIAWS.AgentCoreSandboxes(Base).pipe(Layer.provide(AI.EphemeralWorkspaces));
 * ```
 *
 * **Example:** Sandboxes that keep their files while suspended
 * ```typescript
 * import * as AIAWS from "@alchemy.run/ai/AWS";
 * import * as AWS from "@alchemy.run/aws";
 * import * as Layer from "effect/Layer";
 *
 * const Base = AWS.Bedrock.ToolRunner("Base", {});
 *
 * // Mounts session storage on Base, the runtime the sandboxes run on.
 * export const Sandbox = AIAWS.AgentCoreSandboxes(Base).pipe(Layer.provide(AIAWS.AgentCoreWorkspaces()));
 * ```
 *
 * @layer
 * @provides AI.Sandboxes
 * @peer @alchemy.run/aws
 */
export const AgentCoreSandboxes = <E, R>(runtime: Effect.Effect<AgentCore.Runtime, E, R>) =>
  Layer.effect(
    SandboxesService,
    Effect.gen(function* () {
      const resolved = yield* runtime;
      // The sandboxes are the runtime's sessions: their workspaces mount on it.
      const workspaces = yield* mountWorkspaces(USE, resolved);
      const command = yield* AgentCore.InvokeAgentRuntimeCommand(resolved);
      const stop = yield* AgentCore.StopRuntimeSession(resolved);
      const session = (key: string) => runtimeSessionSandbox(command, sessionOf(key));
      const end = (key: string) =>
        stop({ runtimeSessionId: sessionOf(key) }).pipe(
          // A session that never started, or already ended, is gone.
          Effect.catchTag("ResourceNotFoundException", () => Effect.void),
        );
      return {
        open: (key) => openWorkspace(workspaces, key, session(key), USE),
        // Without a workspace that lasts, stopping a session would take its files with it.
        suspend: (key) => (workspaces.lasting ? end(key) : Effect.void),
        remove: (key) =>
          removeWorkspace(workspaces, key, Effect.succeed(session(key))).pipe(
            Effect.andThen(end(key)),
          ),
      };
    }),
  ).pipe(
    Layer.provide(
      Layer.mergeAll(AgentCore.InvokeAgentRuntimeCommandHttp, AgentCore.StopRuntimeSessionHttp),
    ),
  );

/**
 * `AI.Harness` on Claude Managed Agents for Amazon Bedrock.
 *
 * @module
 */
import * as Bedrock from "@alchemy.run/aws/Bedrock";
import * as AgentCore from "@alchemy.run/aws/BedrockAgentCore";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as CodingToolTags from "../CodingTools.ts";
import { makeHarness, type Harness } from "../Harness.ts";
import {
  MANAGED_AGENTS_ENGINE,
  managedAgentsEngine,
  type ManagedAgentsPlatform,
} from "../internal/ManagedAgents.ts";
import { Sandboxes } from "../Sandbox.ts";
import type { ToolTagClass } from "../Tool.ts";
import { runtimeSessionSandbox } from "./internal/RuntimeSession.ts";

const PLATFORM: ManagedAgentsPlatform = {
  harness: "AIAWS.ManagedAgentsHarness",
  codingTools: "AIAWS.ManagedAgentsCodingTools",
  where: "in the session's container",
  model:
    "is not one Bedrock hosts. Claude Managed Agents calls the model itself: provide it with AIAWS.Model.",
  noSandbox: "This harness was given no AI.Sandboxes: provide AIAWS.ManagedAgentsHarness whole.",
};

const native = <Self>(tag: ToolTagClass<Self, string>): Layer.Layer<Self> =>
  tag.native(MANAGED_AGENTS_ENGINE, tag.toolName);

/**
 * A Layer for every tool in `AI.CodingTools`: Claude's own `bash`, `read`,
 * `edit`, `write`, `grep` and `glob`. They run in the session's container on
 * the runtime {@link ManagedAgentsHarness} was given, never in your program.
 *
 * @layer
 * @provides AI.Bash, AI.Read, AI.Edit, AI.Write, AI.Grep, AI.Glob
 */
export const ManagedAgentsCodingTools = Layer.mergeAll(
  native(CodingToolTags.Bash),
  native(CodingToolTags.Read),
  native(CodingToolTags.Edit),
  native(CodingToolTags.Write),
  native(CodingToolTags.Grep),
  native(CodingToolTags.Glob),
);

/** Options of {@link ManagedAgentsHarness}. */
export interface ManagedAgentsHarnessOptions<E, R> {
  /**
   * Where the service runs each session's commands (`bash`, `read`,
   * `edit`, …): an `AWS.Bedrock.ToolRunner`, one container per session.
   * The loop itself runs in Bedrock.
   */
  readonly tools: Effect.Effect<AgentCore.Runtime, E, R>;
}

/**
 * Run processes on Claude Managed Agents for Amazon Bedrock: Claude's own
 * agent loop, operated by AWS and signed for with the host's role. There is
 * no API key, and the transcript, the queue and the turn are kept by the
 * service, so a host that restarts finds a turn where it stands.
 *
 * `tools` is where Claude's coding tools run: an `AWS.Bedrock.ToolRunner`,
 * an AgentCore Runtime on AWS's tool runner image, one container per
 * session. It's not a harness: the loop runs in Bedrock, and this Layer is
 * what drives it. Everything else a process mentions runs in your program,
 * with its bindings, when the model calls it: your own tools (`AI.Tool`),
 * the tools of an MCP server (`AI.McpServer`), and the programs of
 * `AI.CodeMode(...)`. A tool's `AI.Sandbox` is that session's container, so
 * it sees the files Claude's tools wrote. Every model must be one Bedrock
 * hosts (`AIAWS.Model`), named by its inference profile.
 *
 * The host must run as an IAM role: the service refuses a user's key. A
 * session's model is fixed by its first message, and a session keeps the
 * prose and tools it started with. The service counts every message and
 * every tool result against 60 sends a minute for the account: reach tools
 * that are called often from programs, which answer many calls in one.
 * Provide `AIAWS.TableStorage` wherever a host can restart.
 *
 * What a sandbox is granted (`SandboxGrant`) reaches the commands your
 * tools run through `AI.Sandbox`, never the ones Claude's own `bash` runs.
 *
 * **Example:** A process on Claude Managed Agents
 * ```typescript
 * import * as AI from "@alchemy.run/ai";
 * import * as AIAWS from "@alchemy.run/ai/AWS";
 * import * as Layer from "effect/Layer";
 * import { EngineerLive } from "./Engineer.process.ts";
 * import { Smart } from "./Models.ts";
 * import { Sessions } from "./Sessions.ts";
 * import { ToolRunner } from "./ToolRunner.ts";
 *
 * export const Live = EngineerLive.pipe(
 *   Layer.provide(
 *     Layer.mergeAll(
 *       AIAWS.ManagedAgentsCodingTools,
 *       AIAWS.TableStorage(Sessions),
 *       AI.DefaultModel(Smart),
 *     ).pipe(
 *       Layer.provideMerge(
 *         Layer.mergeAll(
 *           AIAWS.ManagedAgentsHarness({ tools: ToolRunner }),
 *           AIAWS.Model(Smart, { model: "us.anthropic.claude-sonnet-5-5" }),
 *         ),
 *       ),
 *     ),
 *   ),
 * );
 * ```
 *
 * @layer
 * @provides AI.Harness
 * @provides AI.Sandboxes
 * @peer @alchemy.run/aws
 */
export const ManagedAgentsHarness = <E, R>({
  tools: runtime,
}: ManagedAgentsHarnessOptions<E, R>): Layer.Layer<Harness | Sandboxes, E, R> =>
  Layer.mergeAll(
    Layer.unwrap(
      Effect.gen(function* () {
        const sessions = yield* Bedrock.CreateAgentSession(yield* runtime);
        return makeHarness<never>(MANAGED_AGENTS_ENGINE, (options) =>
          managedAgentsEngine(sessions, PLATFORM, options),
        );
      }),
    ).pipe(Layer.provide(Bedrock.CreateAgentSessionHttp)),
    // A session's sandbox is its container on the runtime: the key is the
    // session's id at the service, and its life is the session's. A tool
    // that uses `AI.Sandbox` reaches the runtime through this Layer.
    Layer.effect(
      Sandboxes,
      Effect.gen(function* () {
        const command = yield* AgentCore.InvokeAgentRuntimeCommand(yield* runtime);
        return {
          open: (key) => Effect.succeed(runtimeSessionSandbox(command, key)),
          suspend: () => Effect.void,
          remove: () => Effect.void,
        };
      }),
    ).pipe(Layer.provide(AgentCore.InvokeAgentRuntimeCommandHttp)),
  ) as Layer.Layer<Harness | Sandboxes, E, R>;

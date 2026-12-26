import type { AnthropicOpError } from "@distilled.cloud/anthropic/Protocol";
import * as Binding from "alchemy/Binding";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import * as Data from "effect/Data";
import type * as Effect from "effect/Effect";
import type * as Stream from "effect/Stream";
import type { Runtime } from "../BedrockAgentCore/Runtime.ts";

/** A session's event stream could not be opened, or broke. */
export class AgentSessionStreamError extends Data.TaggedError("AgentSessionStreamError")<{
  /** The HTTP status, or 0 when no response arrived. */
  readonly status: number;
  readonly message: string;
}> {}

/**
 * What a call to Claude Managed Agents on Amazon Bedrock fails with: the
 * API's own typed errors (`NotFound`, `TooManyRequests`, `Forbidden`, …),
 * or a broken event stream.
 */
export type ManagedAgentsError = AnthropicOpError | AgentSessionStreamError;

/** What an agent's sessions run with. Each change makes a new version. */
export interface ManagedAgent {
  /** At most 256 characters. */
  readonly name: string;
  /**
   * A Bedrock inference profile id such as `us.anthropic.claude-sonnet-5-5`.
   * A bare Claude model name is refused.
   */
  readonly model: string;
  /** The system prompt. */
  readonly system?: string;
  /** Tool entries as the API takes them: `agent_toolset_20260401`, `custom`, `mcp_toolset`. */
  readonly tools?: ReadonlyArray<unknown>;
  readonly metadata?: Readonly<Record<string, string>>;
}

/** An event of a session, as the service reports it. `type` tells them apart. */
export interface ManagedAgentEvent {
  readonly id: string;
  readonly type: string;
  readonly [key: string]: unknown;
}

/** A session's sessions and agents on Claude Managed Agents, called as the host. */
export interface AgentSessionClient {
  /** The agent with this name, made if there is none. Gives its id. */
  readonly agent: (
    agent: ManagedAgent,
  ) => Effect.Effect<string, ManagedAgentsError, RuntimeContext>;
  /** Start a session of an agent on the bound runtime. Gives its id. Not idempotent. */
  readonly create: (options: {
    readonly agent: string;
    readonly title?: string;
    readonly metadata?: Readonly<Record<string, string>>;
  }) => Effect.Effect<string, ManagedAgentsError, RuntimeContext>;
  /**
   * The id of the newest session with this title, among those of `agent`
   * when one is named. A listed session does not carry its metadata, so a
   * session to be found again is given a title that says which it is.
   */
  readonly find: (options: {
    readonly agent?: string;
    readonly title: string;
  }) => Effect.Effect<string | undefined, ManagedAgentsError, RuntimeContext>;
  /** `idle`, `running` or `terminated`, or `undefined` when there is no such session. */
  readonly status: (
    session: string,
  ) => Effect.Effect<string | undefined, ManagedAgentsError, RuntimeContext>;
  /**
   * Send events (`user.message`, `user.interrupt`, `user.custom_tool_result`, …).
   * Gives them back as the service stored them, with their ids. It returns
   * once they are stored, not when the turn ends.
   */
  readonly send: (
    session: string,
    events: ReadonlyArray<Readonly<Record<string, unknown>>>,
  ) => Effect.Effect<ReadonlyArray<ManagedAgentEvent>, ManagedAgentsError, RuntimeContext>;
  /** Every event of the session so far, oldest first. */
  readonly list: (
    session: string,
  ) => Stream.Stream<ManagedAgentEvent, ManagedAgentsError, RuntimeContext>;
  /**
   * Events as they happen, over one connection. It ends when the service
   * closes it, which it does after 10 minutes without an event: `list` what
   * was missed and follow again.
   */
  readonly follow: (
    session: string,
  ) => Stream.Stream<ManagedAgentEvent, ManagedAgentsError, RuntimeContext>;
  /** Delete the session and its events, and stop its container. Does nothing when it is gone. */
  readonly delete: (session: string) => Effect.Effect<void, ManagedAgentsError, RuntimeContext>;
}

/**
 * Runs sessions of Claude Managed Agents for Amazon Bedrock: Claude's own
 * agent loop, operated by AWS. The loop and the transcript live in Bedrock.
 * The built-in tools (`bash`, `read`, `edit`, …) run in a container of the
 * bound `AWS.BedrockAgentCore.Runtime`, one per session, and custom tools
 * run in your own program.
 *
 * There is no API key. Requests are signed with the host's role, and the
 * binding grants that role the `bedrock:*Anthropic*` actions on the
 * account's projects, session creation on this one runtime, and
 * `iam:PassRole` on the session role. The session role is created by the
 * binding: Bedrock assumes it to call the model and to start and stop the
 * runtime's containers, and it can do nothing else.
 *
 * The API accepts role credentials only, so the host must run as a role
 * (a Lambda Function, an ECS Task, an EC2 Instance). The runtime must run
 * AWS's tool runner image. Any command the model runs there can use the
 * runtime role's permissions, so give that role only what the commands need.
 * Provide the implementation with
 * `Effect.provide(AWS.Bedrock.CreateAgentSessionHttp)`.
 *
 * ### Running a session
 * **Example:** Ask an agent to run a command
 * ```typescript
 * // init: bind the runtime the tools run on
 * const sessions = yield* AWS.Bedrock.CreateAgentSession(runtime);
 *
 * // runtime
 * const agent = yield* sessions.agent({
 *   name: "inspector",
 *   model: "us.anthropic.claude-sonnet-5-5",
 *   tools: [
 *     {
 *       type: "agent_toolset_20260401",
 *       default_config: { permission_policy: { type: "always_allow" } },
 *     },
 *   ],
 * });
 * const session = yield* sessions.create({ agent });
 * yield* sessions.send(session, [
 *   { type: "user.message", content: [{ type: "text", text: "Run uname -a." }] },
 * ]);
 * ```
 *
 * **Example:** Follow a session until its turn ends
 * ```typescript
 * const events = yield* sessions.follow(session).pipe(
 *   Stream.takeUntil((event) => event.type === "session.status_idle"),
 *   Stream.runCollect,
 * );
 * ```
 *
 * @binding
 */
export interface CreateAgentSession extends Binding.Service<
  CreateAgentSession,
  "AWS.Bedrock.CreateAgentSession",
  <R extends Runtime>(runtime: R) => Effect.Effect<AgentSessionClient>
> {}

export const CreateAgentSession = Binding.Service<CreateAgentSession>(
  "AWS.Bedrock.CreateAgentSession",
);

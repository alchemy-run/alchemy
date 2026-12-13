import type * as sessions from "@distilled.cloud/anthropic/unstable/beta_sessions";
import * as Binding from "alchemy/Binding";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import type * as Effect from "effect/Effect";
import type * as Stream from "effect/Stream";
import type { Agent } from "./Agent.ts";
import type { Environment } from "./Environment.ts";

/** A session as the API reports it. */
export type Session = sessions.BetaManagedAgentsSession;
/** An event in a session's history: a message, a tool call, a status change. */
export type SessionEvent = sessions.BetaManagedAgentsSessionEvent;
/** An event you send to a session: a user message, an interrupt, a tool result. */
export type SessionEventParams = sessions.SendSessionEventsRequestEventsList[number];

/** What to start a session with. The agent and environment are the bound ones. */
export interface CreateSessionOptions extends Omit<
  sessions.CreateSessionRequest,
  "agent" | "environment_id" | "anthropicBeta" | "anthropicVersion" | "anthropicWorkspaceId"
> {
  /**
   * The agent version to run.
   * @default the agent's latest version
   */
  agentVersion?: number;
  /**
   * What this session runs instead of the agent's own configuration. Each
   * field given replaces the agent's; the agent is unchanged.
   */
  overrides?: SessionOverrides;
}

/** A session's own model, system prompt, tools, MCP servers and skills, in place of its agent's. */
export type SessionOverrides = Omit<
  sessions.BetaManagedAgentsAgentWithOverridesParams,
  "type" | "id" | "version"
>;

/** Which of a session's events to read. */
export type SessionEventsOptions = Pick<
  sessions.ListSessionEventsRequest,
  "order" | "types__" | "limit" | "created_at_gte_" | "created_at_gt_"
>;

/** Start sessions of one agent in one environment, and talk to them. */
export interface SessionsClient {
  /**
   * Starts a session. Its container is provisioned in the background; the
   * agent starts working once the session has a user event, from
   * `initial_events` here or from `send`.
   */
  create(
    options?: CreateSessionOptions,
  ): Effect.Effect<Session, sessions.CreateSessionError, RuntimeContext>;
  /** The session with this id, or `undefined`. */
  get(
    sessionId: string,
  ): Effect.Effect<Session | undefined, sessions.GetSessionError, RuntimeContext>;
  /**
   * Sends events to a session: user messages, interrupts, tool results.
   * Returns them as the session stored them, each with its id.
   */
  send(
    sessionId: string,
    events: ReadonlyArray<SessionEventParams>,
  ): Effect.Effect<ReadonlyArray<SessionEvent>, sessions.SendSessionEventsError, RuntimeContext>;
  /** The session's events, oldest first, read page by page as the stream is pulled. */
  events(
    sessionId: string,
    options?: SessionEventsOptions,
  ): Stream.Stream<SessionEvent, sessions.ListSessionEventsError, RuntimeContext>;
  /** The sessions this host started, newest first. */
  list(): Stream.Stream<Session, sessions.ListSessionsError, RuntimeContext>;
  /** Archives a session: it stops, and its history stays readable. */
  archive(sessionId: string): Effect.Effect<void, sessions.ArchiveSessionError, RuntimeContext>;
  /** Deletes a session and its history. Deleting one that is gone succeeds. */
  delete(sessionId: string): Effect.Effect<void, sessions.DeleteSessionError, RuntimeContext>;
}

/**
 * Start sessions of an {@link Agent} in an {@link Environment} from your
 * own code: a session per user request, per ticket, per pull request.
 *
 * A session is one run of the agent in its own container. You send it
 * events and read back what the agent did.
 *
 * Sessions started at run time are tagged with the stack, stage and host
 * (`alchemy::stack`, `alchemy::stage`, `alchemy::id` in their metadata) and
 * are not deleted when the stack is destroyed. `list()` returns the ones
 * this host started. Metadata you pass to `create` merges underneath; it
 * never replaces the `alchemy::*` keys.
 *
 * The host calls the API with the deploying stack's API key, bound into it
 * as a secret: Claude API keys have no scopes and cannot be created through
 * the API, so there is no narrower credential to give it.
 *
 * ### Starting a session
 * **Example:** A session per request, on a Worker
 * ```typescript
 * export default class Api extends Cloudflare.Worker<Api>()(
 *   "Api",
 *   { main: import.meta.url },
 *   Effect.gen(function* () {
 *     const sessions = yield* Anthropic.CreateSession(Coder, Sandbox);
 *     return {
 *       fetch: Effect.gen(function* () {
 *         const session = yield* sessions.create({
 *           title: "Fix the flaky test",
 *           initial_events: [
 *             { type: "user.message", content: [{ type: "text", text: "Fix the flaky test." }] },
 *           ],
 *         });
 *         return yield* HttpServerResponse.json({ sessionId: session.id });
 *       }).pipe(Effect.orDie),
 *     };
 *   }).pipe(Effect.provide(Anthropic.CreateSessionHttp)),
 * ) {}
 * ```
 *
 * ### Talking to a session
 * **Example:** Send a message and read the agent's replies
 * ```typescript
 * yield* sessions.send(sessionId, [
 *   { type: "user.message", content: [{ type: "text", text: "Now add a regression test." }] },
 * ]);
 * const replies = yield* sessions
 *   .events(sessionId, { types__: ["agent.message"] })
 *   .pipe(Stream.runCollect);
 * ```
 *
 * ### Overriding the agent for one session
 * **Example:** A session with its own prompt and model
 * ```typescript
 * const session = yield* sessions.create({
 *   overrides: {
 *     model: "claude-haiku-4-5",
 *     system: "Answer in one sentence.",
 *   },
 * });
 * ```
 *
 * ### Capping what a session spends
 * **Example:** Stop at $5 of list-price usage
 * ```typescript
 * const session = yield* sessions.create({
 *   budget: { type: "limit", max_list_cost: { currency: "USD", amount: "500" } },
 * });
 * ```
 *
 * @binding
 * @product Session
 */
export interface CreateSession extends Binding.Service<
  CreateSession,
  "Anthropic.CreateSession",
  (agent: Agent, environment: Environment) => Effect.Effect<SessionsClient>
> {}

export const CreateSession = Binding.Service<CreateSession>("Anthropic.CreateSession");

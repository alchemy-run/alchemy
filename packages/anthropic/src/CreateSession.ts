import type * as sessions from "@distilled.cloud/anthropic/unstable/beta_sessions";
import * as Binding from "alchemy/Binding";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import type * as Effect from "effect/Effect";
import type * as Redacted from "effect/Redacted";
import type * as Stream from "effect/Stream";
import type { Agent } from "./Agent.ts";
import type { Environment } from "./Environment.ts";
import type { MemoryStore } from "./MemoryStore.ts";
import type { Vault } from "./Vault.ts";

/**
 * A resource, or its declaration still to be yielded: `Notes` as well as
 * `yield* Notes`. The binding yields a declaration itself.
 */
export type Declaration<R> = R | Effect.Effect<R, never, any>;

/** A memory store every session the binding starts has mounted. */
export interface SessionMemoryStore {
  /** The store to mount. */
  store: Declaration<MemoryStore>;
  /**
   * Whether sessions may write to it.
   * @default "read_write"
   */
  access?: "read_write" | "read_only";
  /** What the agent is told the store is for, in its system prompt. */
  instructions?: string;
}

/** What every session the binding starts is given. */
export interface CreateSessionProps {
  /**
   * Vaults whose credentials every session may use. Vaults you pass to
   * `create` as `vault_ids` are added to these.
   */
  vaults?: Array<Declaration<Vault>>;
  /**
   * Memory stores mounted into every session's container. Resources you
   * pass to `create` are added to these.
   */
  memoryStores?: Array<Declaration<MemoryStore> | SessionMemoryStore>;
}

/** A session as the API reports it. */
export type Session = sessions.BetaManagedAgentsSession;
/** An event in a session's history: a message, a tool call, a status change. */
export type SessionEvent = sessions.BetaManagedAgentsSessionEvent;
/** What the agent said: one of its messages to the user. */
export type AgentMessageEvent = sessions.BetaManagedAgentsAgentMessageEvent;

/** Whether an event is something the agent said. */
export const isAgentMessage = (event: SessionEvent): event is AgentMessageEvent =>
  event.type === "agent.message";

/** The text of everything the agent said in these events, a string per message. */
export const agentText = (events: Iterable<SessionEvent>): string[] =>
  Array.from(events)
    .filter(isAgentMessage)
    .map((event) =>
      event.content
        .flatMap((block) => ("text" in block && typeof block.text === "string" ? [block.text] : []))
        .join(""),
    );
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

/** What to change on a running session. A field left out is unchanged. */
export type UpdateSessionOptions = Omit<
  sessions.UpdateSessionRequest,
  "session_id" | "anthropicBeta" | "anthropicVersion" | "anthropicWorkspaceId"
>;

/** One of the threads a multi-agent session runs: the coordinator's, or a subagent's. */
export type SessionThread = sessions.BetaManagedAgentsSessionThread;
/** A file or repository mounted into a session's container. */
export type SessionResource = sessions.BetaManagedAgentsSessionResource;
/** A file to mount into a session's container. */
export type SessionResourceParams = sessions.BetaManagedAgentsFileResourceParams;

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
  /**
   * Changes a session's title, metadata, vaults, budget or agent version.
   * Metadata keys you pass merge into the session's; a `null` value removes
   * a key.
   */
  update(
    sessionId: string,
    options: UpdateSessionOptions,
  ): Effect.Effect<Session, sessions.UpdateSessionError, RuntimeContext>;
  /** The session's threads, read page by page as the stream is pulled. */
  threads(
    sessionId: string,
  ): Stream.Stream<SessionThread, sessions.ListSessionThreadsError, RuntimeContext>;
  /** One thread of a session, or `undefined`. */
  thread(
    sessionId: string,
    threadId: string,
  ): Effect.Effect<SessionThread | undefined, sessions.GetSessionThreadError, RuntimeContext>;
  /** One thread's events, oldest first, read page by page as the stream is pulled. */
  threadEvents(
    sessionId: string,
    threadId: string,
  ): Stream.Stream<SessionEvent, sessions.ListSessionThreadEventsError, RuntimeContext>;
  /** Archives a thread: it stops, and its events stay readable. */
  archiveThread(
    sessionId: string,
    threadId: string,
  ): Effect.Effect<SessionThread, sessions.ArchiveSessionThreadError, RuntimeContext>;
  /** The files and repositories mounted into the session's container. */
  resources(
    sessionId: string,
  ): Stream.Stream<SessionResource, sessions.ListSessionResourcesError, RuntimeContext>;
  /** Mounts an uploaded file into the session's container. */
  addResource(
    sessionId: string,
    resource: SessionResourceParams,
  ): Effect.Effect<
    sessions.AddSessionResourceResponse,
    sessions.AddSessionResourceError,
    RuntimeContext
  >;
  /** One mounted resource, or `undefined`. */
  resource(
    sessionId: string,
    resourceId: string,
  ): Effect.Effect<
    sessions.GetSessionResourceResponse | undefined,
    sessions.GetSessionResourceError,
    RuntimeContext
  >;
  /** Replaces the access token a mounted repository is cloned and pushed with. */
  rotateResourceToken(
    sessionId: string,
    resourceId: string,
    token: Redacted.Redacted<string>,
  ): Effect.Effect<
    sessions.UpdateSessionResourceResponse,
    sessions.UpdateSessionResourceError,
    RuntimeContext
  >;
  /** Unmounts a resource. Removing one that is gone succeeds. */
  removeResource(
    sessionId: string,
    resourceId: string,
  ): Effect.Effect<void, sessions.DeleteSessionResourceError, RuntimeContext>;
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
 * const events = yield* sessions.events(sessionId).pipe(Stream.runCollect);
 * const replies = Anthropic.agentText(events);
 * ```
 *
 * ### Giving every session memory and credentials
 * **Example:** Mount a memory store and a vault into each session
 * ```typescript
 * const sessions = yield* Anthropic.CreateSession(Coder, Sandbox, {
 *   memoryStores: [{ store: Preferences, access: "read_only" }],
 *   vaults: [Team],
 * });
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
 * ### Giving a session files
 * **Example:** Mount an uploaded file into a running session
 * ```typescript
 * const resource = yield* sessions.addResource(sessionId, {
 *   type: "file",
 *   file_id: file.id,
 *   mount_path: "/workspace/orders.csv",
 * });
 * ```
 *
 * ### Reading a multi-agent session
 * **Example:** Read what each subagent did
 * ```typescript
 * const threads = yield* sessions.threads(sessionId).pipe(Stream.runCollect);
 * for (const thread of threads) {
 *   const events = yield* sessions.threadEvents(sessionId, thread.id).pipe(Stream.runCollect);
 * }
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
  (
    agent: Agent,
    environment: Environment,
    props?: CreateSessionProps,
  ) => Effect.Effect<SessionsClient>
> {}

export const CreateSession = Binding.Service<CreateSession>("Anthropic.CreateSession");

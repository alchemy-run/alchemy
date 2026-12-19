import { HarnessError } from "@alchemy.run/ai/Harness";
import type { NotStarted, Session } from "@alchemy.run/ai/Process";
import type * as Remote from "@distilled.cloud/nanocode";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import * as Effect from "effect/Effect";
import type { AgentRuntime, Contracts } from "nanocode-ts";
import type { Client } from "./Client.ts";
import { failure } from "./Runtime.ts";

type Control<A> = Effect.Effect<A, HarnessError | NotStarted, RuntimeContext>;

/** Paging through the agent directory, by agent ID. */
export interface AgentsPageOptions {
  /** Start after this agent ID. */
  readonly after?: number;
  /** @default 100 */
  readonly limit?: number;
}

/** Paging through one child's logged events. */
export interface SubagentEventsOptions {
  /** Start after this cursor: `next_cursor` of the previous page. */
  readonly after?: number;
  /** The most events to return. */
  readonly limit?: number;
  /** Include the events of the child's own children. */
  readonly subtree?: boolean;
}

/**
 * The child agents of one Nanocode session. Every method has the name of the
 * SDK runtime's own subagent control, and the same answer on a local session
 * as on a Split runner.
 */
export interface Subagents {
  /** Every child, in agent ID order. */
  readonly agents: Control<ReadonlyArray<Contracts.AgentDirectoryEntry>>;
  /** One page of children, in agent ID order. Pass `next_after_agent_id` as `after`. */
  readonly agentsPage: (options?: AgentsPageOptions) => Control<{
    readonly agents: ReadonlyArray<Contracts.AgentDirectoryEntry>;
    readonly next_after_agent_id: number | null;
  }>;
  /** One page of a child's logged events. A Split runner keeps them; a local runtime does not. */
  readonly events: (
    id: number,
    options?: SubagentEventsOptions,
  ) => Control<typeof Remote.LogPage.Type>;
  /** Send the child a message, as its user. */
  readonly sendUserMessage: (
    id: number,
    message: string,
    priority?: Contracts.MessagePriority,
  ) => Control<Contracts.MessageReceipt>;
  /** Ask the child about its conversation without adding a turn. */
  readonly sideQuestion: (id: number, question: string) => Control<Contracts.SideAnswer>;
  /** Cap what the child may spend, in US dollars. `null` removes the cap. */
  readonly setBudget: (id: number, usd: number | null) => Control<Contracts.AgentSummary>;
  /** Stop the child's current turn. Answers every agent it stopped. */
  readonly interrupt: (id: number) => Control<ReadonlyArray<Contracts.AgentSummary>>;
  /** Close the child and its own children. Answers every agent it closed. */
  readonly close: (id: number) => Control<ReadonlyArray<Contracts.AgentSummary>>;
}

/** The key under which a managed session carries its {@link Subagents}. */
export const SubagentsTypeId: unique symbol = Symbol.for("@alchemy.run/nanocode/Subagents");

/** A session that controls its child agents through the session itself. */
export interface ManagesSubagents {
  readonly [SubagentsTypeId]: Subagents;
}

const unsupported = (what: string) =>
  Effect.fail(new HarnessError({ message: `This Nanocode transport cannot ${what}` }));

function attempt<A>(call: (signal: AbortSignal) => Promise<A>) {
  return Effect.tryPromise({ try: call, catch: failure });
}

function transport(session: Client | AgentRuntime.AgentRuntime): Subagents {
  const control = session.subagents;
  const runtime = control && "setBudget" in control ? control : undefined;
  const use = <A>(
    run: (api: NonNullable<typeof control>, signal: AbortSignal) => Promise<A>,
  ): Control<A> =>
    control ? attempt((signal) => run(control, signal)) : unsupported("control subagents");
  return {
    agents: use((api, signal) => api.agents({ signal })),
    agentsPage: (options = {}) =>
      runtime
        ? attempt(() => runtime.agentsPage({ after: options.after, limit: options.limit ?? 100 }))
        : unsupported("page subagents"),
    events: () => unsupported("read subagent events"),
    sendUserMessage: (id, message, priority) =>
      use((api) => api.sendUserMessage(id, { message, priority })),
    sideQuestion: (id, question) =>
      use((api, signal) => api.sideQuestion(id, { question, signal })),
    setBudget: (id, usd) =>
      runtime ? attempt(() => runtime.setBudget(id, usd)) : unsupported("set subagent budgets"),
    interrupt: (id) => use((api) => api.interrupt(id)),
    close: (id) => use((api) => api.close(id)),
  };
}

/**
 * Control a session's child agents. Pass a session from `Nanocode.Harness`
 * or from a process on `SplitSessions`: each call then takes the session's
 * lock and access checks, and needs the session to be open or started. An
 * SDK client or an open runtime is controlled directly.
 *
 * **Example:** Cap and message a child of a managed session
 * ```ts
 * const children = Nanocode.subagents(harness.session("review"))
 * const { agents } = yield* children.agentsPage({ limit: 10 })
 * yield* children.setBudget(agents[0].agent_id, 0.5)
 * yield* children.sendUserMessage(agents[0].agent_id, "Stop after the summary.")
 * ```
 */
export function subagents(
  session: ManagesSubagents | Session | Client | AgentRuntime.AgentRuntime,
): Subagents {
  if (SubagentsTypeId in session) return (session as ManagesSubagents)[SubagentsTypeId];
  if ("subagents" in session) return transport(session as Client | AgentRuntime.AgentRuntime);
  const none = unsupported("control subagents of this session");
  return {
    agents: none,
    agentsPage: () => none,
    events: () => none,
    sendUserMessage: () => none,
    sideQuestion: () => none,
    setBudget: () => none,
    interrupt: () => none,
    close: () => none,
  };
}

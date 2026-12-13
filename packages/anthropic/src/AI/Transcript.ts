/**
 * A Managed Agents session's events, read into what an Alchemy session
 * reports: its transcript, what is in flight, and whether it is working.
 *
 * @module
 */
import type {
  LiveTool,
  QueuedMessage,
  SessionEntry,
  SessionLive,
  SessionState,
  SessionUsage,
  StopReason,
} from "@alchemy.run/ai/Session";

/** One event of a session, as the API lists it. Only the fields read here. */
export interface LogEvent {
  readonly type: string;
  readonly id: string;
  readonly processed_at?: string | null | undefined;
  readonly [key: string]: unknown;
}

/** A call of one of your tools that has no result yet: the session waits for it. */
export interface PendingCall {
  /** The `agent.custom_tool_use` event's id: what the result names. */
  readonly id: string;
  readonly name: string;
  readonly input: unknown;
}

/** What a session's events say. */
export interface View {
  /** The stored transcript, numbered from 1. */
  readonly entries: ReadonlyArray<SessionEntry>;
  readonly live: SessionLive;
  readonly state: SessionState;
  /** Calls of your tools the session waits on. */
  readonly pending: ReadonlyArray<PendingCall>;
  /** The ids of the user messages the agent has read. */
  readonly read: ReadonlySet<string>;
  /** The newest answer: the text of the last assistant item. */
  readonly answer: string;
}

/** The text of a list of content blocks. */
export const textOf = (content: unknown): string =>
  Array.isArray(content)
    ? content
        .flatMap((block: { readonly type?: unknown; readonly text?: unknown }) =>
          block.type === "text" && typeof block.text === "string" ? [block.text] : [],
        )
        .join("")
    : "";

/** How a turn ended, from the `stop_reason` of the event that ended it. */
const stoppedOf = (
  reason: string | undefined,
  interrupted: boolean,
  error: string | undefined,
): { readonly stopReason: StopReason; readonly error?: string } => {
  if (interrupted) return { stopReason: "cancelled" };
  switch (reason) {
    case "refusal":
      return { stopReason: "refusal" };
    case "retries_exhausted":
      return { stopReason: "error", error: error ?? "The session ran out of retries." };
    case "budget_reached":
      return { stopReason: "error", error: "The session reached its budget." };
    default:
      return { stopReason: "end_turn" };
  }
};

const TOOL_USES: ReadonlyArray<string> = [
  "agent.tool_use",
  "agent.custom_tool_use",
  "agent.mcp_tool_use",
];

/** The field of a result event that names the call it answers. */
const RESULT_OF: Readonly<Record<string, string>> = {
  "agent.tool_result": "tool_use_id",
  "agent.mcp_tool_result": "mcp_tool_use_id",
  "user.custom_tool_result": "custom_tool_use_id",
};

/**
 * Read a session's events, oldest first. An answer and the tool calls that
 * follow it are one assistant item, stored once something else follows:
 * until then they are in flight.
 *
 * An event the session has not processed yet has no `processed_at`: a user
 * message like that is queued, and the API lists it after everything else
 * until the agent reads it. `size` is the context window of the session's
 * model.
 */
export const read = (events: ReadonlyArray<LogEvent>, size: number | undefined): View => {
  const entries: Array<SessionEntry> = [];
  const calls = new Map<string, { name: string; input: unknown; custom: boolean }>();
  const resolved = new Set<string>();
  const readIds = new Set<string>();
  let open:
    | { text: string; toolCalls: Array<{ id: string; name: string; input: unknown }> }
    | undefined;
  let running = false;
  let waiting = false;
  let interrupted = false;
  let stopped: { readonly stopReason: StopReason; readonly error?: string } | undefined;
  let failure: string | undefined;
  let usage: SessionUsage | undefined;
  let answer = "";

  const close = () => {
    if (open === undefined) return;
    entries.push({ seq: entries.length + 1, item: { type: "assistant", ...open } });
    answer = open.text;
    open = undefined;
  };

  const queued: Array<QueuedMessage> = [];

  for (const event of events) {
    if (event.processed_at === undefined || event.processed_at === null) {
      if (event.type === "user.message") {
        queued.push({ id: event.id, text: textOf(event.content), delivery: "queue" });
      }
      continue;
    }
    if (event.type === "user.message") {
      close();
      readIds.add(event.id);
      entries.push({
        seq: entries.length + 1,
        item: { type: "user", text: textOf(event.content) },
      });
      // A message that was read starts a turn, before the session says it runs.
      running = true;
      interrupted = false;
      stopped = undefined;
      failure = undefined;
    } else if (event.type === "agent.message") {
      close();
      open = { text: textOf(event.content), toolCalls: [] };
    } else if (TOOL_USES.includes(event.type)) {
      open ??= { text: "", toolCalls: [] };
      const name = typeof event.name === "string" ? event.name : "";
      open.toolCalls.push({ id: event.id, name, input: event.input });
      calls.set(event.id, {
        name,
        input: event.input,
        custom: event.type === "agent.custom_tool_use",
      });
    } else if (event.type in RESULT_OF) {
      close();
      const answered = event[RESULT_OF[event.type]!];
      const callId = typeof answered === "string" ? answered : "";
      resolved.add(callId);
      entries.push({
        seq: entries.length + 1,
        item: {
          type: "tool",
          callId,
          name: calls.get(callId)?.name ?? "",
          output: textOf(event.content),
          isError: event.is_error === true,
        },
      });
    } else if (
      event.type === "session.status_running" ||
      event.type === "session.status_rescheduled"
    ) {
      running = true;
      waiting = false;
      stopped = undefined;
    } else if (event.type === "session.status_idle") {
      const reason = (event.stop_reason as { readonly type?: string } | undefined)?.type;
      // Waiting on a tool's result is the middle of a turn, not its end.
      if (reason === "requires_action") {
        waiting = true;
      } else {
        close();
        running = false;
        waiting = false;
        stopped = stoppedOf(reason, interrupted, failure);
      }
    } else if (event.type === "session.status_terminated") {
      close();
      running = false;
      waiting = false;
      stopped = { stopReason: "error", error: failure ?? "The session was terminated." };
    } else if (event.type === "session.error") {
      const error = event.error as
        | { readonly message?: unknown; readonly type?: unknown }
        | undefined;
      failure =
        typeof error?.message === "string"
          ? error.message
          : typeof error?.type === "string"
            ? error.type
            : "The session reported an error.";
    } else if (event.type === "user.interrupt") {
      interrupted = true;
    } else if (event.type === "span.model_request_end") {
      const used = event.model_usage as
        | {
            readonly input_tokens?: number;
            readonly output_tokens?: number;
            readonly cache_creation_input_tokens?: number;
            readonly cache_read_input_tokens?: number;
          }
        | undefined;
      const total =
        (used?.input_tokens ?? 0) +
        (used?.output_tokens ?? 0) +
        (used?.cache_creation_input_tokens ?? 0) +
        (used?.cache_read_input_tokens ?? 0);
      if (total > 0 && size !== undefined) usage = { used: total, size };
    }
  }

  const unanswered = [...calls].filter(([id]) => !resolved.has(id));
  const tools: Array<LiveTool> = unanswered.map(([callId, call]) => ({
    callId,
    name: call.name,
    status: "in_progress",
    input: call.input,
  }));
  const working = running || waiting || queued.length > 0;
  const live: SessionLive = { text: open?.text ?? "", tools };
  return {
    entries,
    live,
    state: {
      status: working ? "working" : "idle",
      queued,
      ...(working ? {} : stopped),
      ...(usage === undefined ? {} : { usage }),
      ...(live.text !== "" || tools.length > 0 ? { live } : {}),
    },
    pending: unanswered.flatMap(([id, call]) =>
      call.custom ? [{ id, name: call.name, input: call.input }] : [],
    ),
    read: readIds,
    answer,
  };
};

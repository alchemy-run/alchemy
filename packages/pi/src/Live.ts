/**
 * What a Pi conversation has in flight, as a session reports it: read from
 * Pi's `pi.live` document, which Pi commits as a turn runs.
 *
 * @module
 */
import type { SessionLive, StopReason, ToolCallStatus } from "@alchemy.run/ai/Session";
import type { ConversationView, LiveState } from "@earendil-works/pi-durable";

/** What a reader is told while a failed request waits to be sent again. */
export const RETRYING = "Trying again";

/** Nothing in flight. */
export const NOTHING: SessionLive = { text: "", tools: [] };

/** The text of one kind of part of a partial answer. */
const partsOf = (content: ReadonlyArray<{ readonly type: string }>, type: string, field: string) =>
  content
    .flatMap((part) => {
      const text = part.type === type ? (part as Record<string, unknown>)[field] : undefined;
      return typeof text === "string" ? [text] : [];
    })
    .join("");

/**
 * What a conversation has not stored yet, from Pi's `pi.live` document: the
 * partial answer Pi commits as the model writes it, the tool calls of the
 * current round, and the calls those tools made themselves.
 */
export const liveOf = (view: ConversationView): SessionLive => {
  const live = view.docs["pi.live"] as LiveState | undefined;
  if (live === undefined) return NOTHING;
  // A call of the round has its arguments in the answer that made it, not in its slot.
  const made = new Map<string, unknown>();
  for (const entry of view.entries) {
    for (const message of entry.model ?? []) {
      if (message.role !== "assistant") continue;
      for (const part of message.content) {
        if (part.type === "toolCall") made.set(part.id, part.arguments);
      }
    }
  }
  const content = (live.generation?.message?.content ?? []) as ReadonlyArray<{
    readonly type: string;
    readonly id?: string;
    readonly name?: string;
    readonly arguments?: unknown;
  }>;
  const reasoning = partsOf(content, "thinking", "thinking");
  const retry = live.generation?.retry;
  const slots = live.tools ?? [];
  // A call the model is still writing is not a slot yet: its round has not started.
  const asked = content.flatMap((part): SessionLive["tools"] =>
    part.type === "toolCall" && part.id !== undefined && part.name !== undefined
      ? [{ callId: part.id, name: part.name, status: "pending", input: part.arguments }]
      : [],
  );
  return {
    text: partsOf(content, "text", "text"),
    ...(reasoning === "" ? {} : { reasoning }),
    tools: [
      ...asked.filter((call) => !slots.some((slot) => slot.callId === call.callId)),
      // A slot with an entry is stored: it is a `tool` item already.
      ...slots
        .filter((slot) => slot.entry === undefined)
        .map((slot) => ({
          callId: slot.callId,
          name: slot.name,
          status: statusOfSlot(slot.status),
          ...(made.has(slot.callId) ? { input: made.get(slot.callId) } : {}),
          ...(slot.output === undefined ? {} : { output: slot.output }),
        })),
      // A nested call is never stored: Pi keeps it until the call that made it settles.
      ...(live.nestedTools ?? []).map((slot) => ({
        callId: slot.callId,
        name: slot.name,
        status: statusOfSlot(slot.status, slot.summary?.isError),
        input: slot.arguments,
        ...(slot.output === undefined ? {} : { output: slot.output }),
        parent: slot.parentCallId,
      })),
    ],
    ...(retry === undefined
      ? {}
      : { notice: { title: RETRYING, severity: "warning" as const, description: retry.error } }),
    // A compaction the answer waits for; one that runs beside it holds nothing up.
    ...((live.compactions ?? []).some((compaction) => compaction.blocking)
      ? { compaction: { status: "in_progress" as const } }
      : {}),
  };
};

/**
 * A slot's status as the Agent Client Protocol names it. A call Pi parks
 * (on an approval, a timer, a child task) has started and has not ended: it
 * is `in_progress`, under whichever name Pi parks it.
 */
const statusOfSlot = (status: string, isError?: boolean): ToolCallStatus =>
  status === "pending"
    ? "pending"
    : status === "done"
      ? isError === true
        ? "failed"
        : "completed"
      : "in_progress";

/** Whether a snapshot says anything: a session that has none of it reports no `live`. */
export const inFlight = (live: SessionLive) =>
  live.text !== "" ||
  live.reasoning !== undefined ||
  live.tools.length > 0 ||
  live.notice !== undefined ||
  live.compaction !== undefined;

/** How a conversation's newest run ended. */
export interface Stopped {
  readonly stopReason: StopReason;
  /** What Pi says of a run that ended in `error`. */
  readonly error?: string;
}

/**
 * How the conversation's newest run ended, for one that is idle. A run Pi
 * ended to start a new context, or because there was nothing to answer, did
 * not fail: like a run that answered, it ended its turn. A conversation
 * with nothing in its transcript has had no turn.
 */
export const stoppedOf = (view: ConversationView): Stopped | undefined => {
  const failed = (view.docs["pi.live"] as LiveState | undefined)?.runFailure;
  if (failed === undefined || failed.reason === "reset" || failed.reason === "nothing_to_answer") {
    return view.entries.length === 0 && view.before === undefined
      ? undefined
      : { stopReason: "end_turn" };
  }
  if (failed.reason === "aborted") return { stopReason: "cancelled" };
  if (failed.reason === "turn_limit") return { stopReason: "max_turn_requests" };
  return { stopReason: "error", ...(failed.detail === undefined ? {} : { error: failed.detail }) };
};

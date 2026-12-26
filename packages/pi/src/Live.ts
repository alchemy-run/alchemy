/**
 * What a Pi conversation has in flight, as a session reports it: read from
 * Pi's `pi.live` document, which Pi commits as a turn runs.
 *
 * @module
 */
import type {
  SessionCompaction,
  SessionLive,
  SessionUsage,
  StopReason,
  ToolCallStatus,
} from "@alchemy.run/ai/Session";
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
  const compaction = compactionOf(live);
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
    ...(compaction === undefined ? {} : { compaction }),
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

/**
 * The compaction that holds the running answer up: one the answer waits
 * for, or the one that failed while a run is still on. One that runs beside
 * an answer holds nothing up, and a failure outlives its run only in Pi.
 */
const compactionOf = (live: LiveState): SessionCompaction | undefined => {
  if ((live.compactions ?? []).some((compaction) => compaction.blocking)) {
    return { status: "in_progress" };
  }
  return live.run !== undefined && live.compactionFailure !== undefined
    ? { status: "failed", error: live.compactionFailure.error }
    : undefined;
};

/** The newest answer a model gave in what the view holds. */
const newestAnswer = (view: ConversationView) => {
  for (let index = view.entries.length - 1; index >= 0; index--) {
    const answer = (view.entries[index]!.model ?? []).findLast(
      (message) => message.role === "assistant",
    );
    if (answer?.role === "assistant") return answer;
  }
  return undefined;
};

/**
 * How full the conversation's context is: what its newest answer's model
 * counted, of the window `sizeOf` says that model has.
 */
export const usageOf = (
  view: ConversationView,
  sizeOf: (model: string) => number | undefined,
): SessionUsage | undefined => {
  const answer = newestAnswer(view);
  if (answer === undefined) return undefined;
  const { usage } = answer;
  const used = usage.totalTokens || usage.input + usage.output + usage.cacheRead + usage.cacheWrite;
  const size = sizeOf(answer.model);
  return used > 0 && size !== undefined ? { used, size } : undefined;
};

/** How an answer ended: whole, cut short, or refused. */
export const stopOfAnswer = (
  answer: { readonly stopReason: string; readonly rawStopReason?: string } | undefined,
): "end_turn" | "max_tokens" | "refusal" =>
  // The model ran out of the tokens one answer may have, or would not answer.
  answer?.stopReason === "length"
    ? "max_tokens"
    : answer?.rawStopReason === "content-filter"
      ? "refusal"
      : "end_turn";

/** How a run that ended without an answer ended, by the reason Pi gives. */
export const stopOfFailure = (reason: string): "cancelled" | "max_turn_requests" | "error" =>
  reason === "aborted" ? "cancelled" : reason === "turn_limit" ? "max_turn_requests" : "error";

/** How a conversation's newest run ended. */
export interface Stopped {
  readonly stopReason: StopReason;
  /** What Pi says of a run that ended in `error`. */
  readonly error?: string;
}

/**
 * How the conversation's newest run ended, for one that is idle. A run Pi
 * ended to start a new context, or because there was nothing to answer, did
 * not fail: it ended as its newest answer did. A conversation with nothing
 * in its transcript has had no turn.
 */
export const stoppedOf = (view: ConversationView): Stopped | undefined => {
  const failed = (view.docs["pi.live"] as LiveState | undefined)?.runFailure;
  if (failed === undefined || failed.reason === "reset" || failed.reason === "nothing_to_answer") {
    if (view.entries.length === 0 && view.before === undefined) return undefined;
    return { stopReason: stopOfAnswer(newestAnswer(view)) };
  }
  const stopReason = stopOfFailure(failed.reason);
  return stopReason === "error" && failed.detail !== undefined
    ? { stopReason, error: failed.detail }
    : { stopReason };
};

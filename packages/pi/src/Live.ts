/**
 * What a Pi conversation has in flight, as a session reports it: read from
 * Pi's `pi.live` document, which Pi commits as a turn runs.
 *
 * @module
 */
import type { SessionFailure, SessionLive } from "@alchemy.run/ai/Session";
import type { ConversationView, LiveState } from "@earendil-works/pi-durable";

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
        status: statusOfSlot(slot.status),
        input: slot.arguments,
        ...(slot.output === undefined ? {} : { output: slot.output }),
        parent: slot.parentCallId,
        ...(slot.summary === undefined ? {} : { isError: slot.summary.isError }),
      })),
    ],
    ...(retry === undefined ? {} : { retry: { error: retry.error, at: retry.at } }),
    // A compaction the answer waits for; one that runs beside it holds nothing up.
    ...((live.compactions ?? []).some((compaction) => compaction.blocking)
      ? { compacting: true }
      : {}),
  };
};

/**
 * A slot's status as a session reports it. Pi parks a call on an approval,
 * a timer or a child task under names of its own: all of them are `waiting`.
 */
const statusOfSlot = (status: string): SessionLive["tools"][number]["status"] =>
  status === "pending" || status === "running" || status === "done" ? status : "waiting";

/** Whether a snapshot says anything: a session that has none of it reports no `live`. */
export const inFlight = (live: SessionLive) =>
  live.text !== "" ||
  live.reasoning !== undefined ||
  live.tools.length > 0 ||
  live.retry !== undefined ||
  live.compacting === true;

/**
 * Why the conversation's newest run ended without an answer. A run Pi ended
 * to start a new context, or because there was nothing to answer, did not fail.
 */
export const failureOf = (view: ConversationView): SessionFailure | undefined => {
  const failed = (view.docs["pi.live"] as LiveState | undefined)?.runFailure;
  if (failed === undefined) return undefined;
  if (failed.reason === "reset" || failed.reason === "nothing_to_answer") return undefined;
  const reason =
    failed.reason === "aborted"
      ? "interrupted"
      : failed.reason === "turn_limit"
        ? "limit"
        : "error";
  return { reason, ...(failed.detail === undefined ? {} : { message: failed.detail }) };
};

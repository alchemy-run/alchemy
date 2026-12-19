/**
 * What a session says about itself, as Schemas: the shapes that cross the
 * network. The module imports only `effect`, so a browser can bundle it.
 *
 * @module
 */
import * as Schema from "effect/Schema";

/** A message a session has stored and not yet read. */
export const QueuedMessage = Schema.Struct({
  /** What `withdraw` takes. */
  id: Schema.String,
  text: Schema.String,
  /** `steer` joins the turn that is running; `queue` waits for it to end. */
  delivery: Schema.Literals(["queue", "steer"]),
});
/** A message a session has stored and not yet read. */
export type QueuedMessage = typeof QueuedMessage.Type;

/** One thing in a session's transcript. */
export const SessionItem = Schema.Union([
  Schema.Struct({ type: Schema.Literal("user"), text: Schema.String }),
  Schema.Struct({
    type: Schema.Literal("assistant"),
    text: Schema.String,
    /** The tools this answer asked for. */
    toolCalls: Schema.Array(
      Schema.Struct({ id: Schema.String, name: Schema.String, input: Schema.Unknown }),
    ),
  }),
  Schema.Struct({
    type: Schema.Literal("tool"),
    /** The call this is the result of. */
    callId: Schema.String,
    name: Schema.String,
    output: Schema.String,
    isError: Schema.Boolean,
  }),
]);
/** One thing in a session's transcript. */
export type SessionItem = typeof SessionItem.Type;

/** A transcript item and where it sits. `seq` grows with every item of the session. */
export const SessionEntry = Schema.Struct({ seq: Schema.Number, item: SessionItem });
/** A transcript item and where it sits. `seq` grows with every item of the session. */
export type SessionEntry = typeof SessionEntry.Type;

/** Whether a session is working on a turn. */
export const SessionStatus = Schema.Literals(["idle", "working"]);
/** Whether a session is working on a turn. */
export type SessionStatus = typeof SessionStatus.Type;

/**
 * Where a tool call stands, as the Agent Client Protocol names it: `pending`
 * has not started (the model is still writing its input, or it waits to be
 * approved), `in_progress` is running, `completed` and `failed` have ended.
 */
export const ToolCallStatus = Schema.Literals(["pending", "in_progress", "completed", "failed"]);
/** Where a tool call stands. */
export type ToolCallStatus = typeof ToolCallStatus.Type;

/** One tool call that has not been stored as a `tool` item yet. */
export const LiveTool = Schema.Struct({
  /** The call's id: its `tool` item carries it as `callId`. */
  callId: Schema.String,
  name: Schema.String,
  /**
   * A call that has ended is in flight until it is stored. A call a tool
   * made is never stored, and stays until the tool that made it ends.
   */
  status: ToolCallStatus,
  /** What the call was made with, as far as the model has written it. */
  input: Schema.optional(Schema.Unknown),
  /** What the tool has printed so far. A harness keeps the end of a long output. */
  output: Schema.optional(Schema.String),
  /** The call that made this one, when a tool called it (a code mode program's calls). */
  parent: Schema.optional(Schema.String),
});
/** One tool call that has not been stored as a `tool` item yet. */
export type LiveTool = typeof LiveTool.Type;

/**
 * Something to tell the user that is not part of the transcript, as the
 * Agent Client Protocol's `notice`: a request that failed and is tried again.
 */
export const SessionNotice = Schema.Struct({
  /** Says it by itself, in a few words. */
  title: Schema.String,
  severity: Schema.Literals(["info", "warning", "error"]),
  /** The detail: the error the harness was given. */
  description: Schema.optional(Schema.String),
});
/** Something to tell the user that is not part of the transcript. */
export type SessionNotice = typeof SessionNotice.Type;

/**
 * A session summarizing its context to make room, as the Agent Client
 * Protocol's `compaction_update`. It is in flight while it holds the answer
 * up, and once it `failed`, until the turn ends.
 */
export const SessionCompaction = Schema.Struct({
  status: Schema.Literals(["in_progress", "failed"]),
  /** Why it failed. */
  error: Schema.optional(Schema.String),
});
/** A session summarizing its context to make room. */
export type SessionCompaction = typeof SessionCompaction.Type;

/**
 * What a working session has not stored yet: the answer as far as the model
 * has written it, and the tool calls that are running. It is a snapshot, so
 * each one replaces the last, and none of it is in `history`. A harness
 * updates it a few times a second, not on every token.
 *
 * Its parts are named as the Agent Client Protocol names its session
 * updates. What differs is that this is the whole of it each time, where the
 * protocol sends chunks to append: a reader that polls, or comes back, needs
 * no earlier one.
 */
export const SessionLive = Schema.Struct({
  /** The answer so far. Empty until the model writes some. */
  text: Schema.String,
  /** The model's reasoning so far, where the model shows it. */
  reasoning: Schema.optional(Schema.String),
  /** The calls of the current answer that have no `tool` item yet, in call order. */
  tools: Schema.Array(LiveTool),
  /** Why nothing is being written, when the session has something to say about it. */
  notice: Schema.optional(SessionNotice),
  /** The session is summarizing its context first. */
  compaction: Schema.optional(SessionCompaction),
});
/** What a working session has not stored yet. */
export type SessionLive = typeof SessionLive.Type;

/**
 * How a session's newest turn ended, as the Agent Client Protocol's
 * `StopReason`: `end_turn` is an answer, `max_tokens` an answer cut short,
 * `max_turn_requests` a turn that ran out of the tool rounds it may take,
 * `refusal` a model that would not go on, and `cancelled` a turn that was
 * stopped. `error` is one more: the model or the harness failed, where the
 * protocol answers the prompt with an error.
 */
export const StopReason = Schema.Literals([
  "end_turn",
  "max_tokens",
  "max_turn_requests",
  "refusal",
  "cancelled",
  "error",
]);
/** How a session's newest turn ended. */
export type StopReason = typeof StopReason.Type;

/**
 * How full a session's context is, as the Agent Client Protocol's
 * `usage_update`: the tokens in it as of the newest answer, and how many
 * its model takes.
 */
export const SessionUsage = Schema.Struct({
  /** Tokens currently in context. */
  used: Schema.Number,
  /** The context window's size in tokens. */
  size: Schema.Number,
});
/** How full a session's context is. */
export type SessionUsage = typeof SessionUsage.Type;

/** How a session's newest turn ended, on its state and its `status` events. */
const stopped = {
  /** How the newest turn ended. Absent while one runs, and before the first. */
  stopReason: Schema.optional(StopReason),
  /** What the harness says of a turn that ended in `error`. */
  error: Schema.optional(Schema.String),
  /** How full the context is, once a model has answered and said. */
  usage: Schema.optional(SessionUsage),
};

/** Where a session stands: whether it is working on a turn, and what is queued for it. */
export const SessionState = Schema.Struct({
  status: SessionStatus,
  queued: Schema.Array(QueuedMessage),
  ...stopped,
  /** What the turn that is running has not stored yet. Absent when there is none of it. */
  live: Schema.optional(SessionLive),
});
/** Where a session stands: whether it is working on a turn, and what is queued for it. */
export type SessionState = typeof SessionState.Type;

/**
 * What a session reports. `status` says whether it is working and what is
 * queued: it is the first event of every `events` stream, and is sent again
 * whenever either changes. One that goes `idle` says how the turn ended. `item` is a transcript item, stored and numbered.
 * `live` is what the running turn has not stored yet: each one replaces the
 * last, and one with no text and no tools says nothing is in flight. Every
 * stream reports one as it starts, after the items stored by then, so a
 * reader that comes back never keeps a draft the session has since stored.
 */
export const SessionEvent = Schema.Union([
  Schema.Struct({
    type: Schema.Literal("status"),
    status: SessionStatus,
    queued: Schema.Array(QueuedMessage),
    ...stopped,
  }),
  Schema.Struct({ type: Schema.Literal("item"), seq: Schema.Number, item: SessionItem }),
  Schema.Struct({ type: Schema.Literal("live"), ...SessionLive.fields }),
]);
/** What a session reports: its status, one transcript item, or what is in flight. */
export type SessionEvent = typeof SessionEvent.Type;

/** Which stored items `history` returns. */
export const HistoryOptions = Schema.Struct({
  /** Only items after this `seq` (before it, when `order` is `"desc"`). */
  after: Schema.optional(Schema.Number),
  /** @default 50 */
  take: Schema.optional(Schema.Number),
  /** @default "asc" */
  order: Schema.optional(Schema.Literals(["asc", "desc"])),
});
/** Which stored items `history` returns. */
export type HistoryOptions = typeof HistoryOptions.Type;

/** A page of a session's items. */
export const SessionPage = Schema.Struct({
  items: Schema.Array(SessionEntry),
  /** The `after` of the next page. Absent on the last one. */
  next: Schema.optional(Schema.Number),
});
/** A page of a session's items. */
export type SessionPage = typeof SessionPage.Type;

/** What a front end may do to a session over its socket. Nothing, unless `serve` allows it. */
export const SessionAction = Schema.Literals(["send", "steer", "withdraw", "interrupt"]);
/** What a front end may do to a session over its socket. */
export type SessionAction = typeof SessionAction.Type;

/**
 * What a front end sends on a session's socket, as JSON text. Each is one
 * method of the session, refused unless `serve` allowed it, and is answered
 * by a `reply` frame with the same `id`.
 */
export const SessionRequest = Schema.Union([
  Schema.Struct({
    type: Schema.Literals(["send", "steer"]),
    id: Schema.String,
    text: Schema.String,
    /** A message sent twice under one id is run once. */
    requestId: Schema.optional(Schema.String),
  }),
  Schema.Struct({
    type: Schema.Literal("withdraw"),
    id: Schema.String,
    /** The `QueuedMessage` to take back. */
    queued: Schema.String,
  }),
  Schema.Struct({ type: Schema.Literal("interrupt"), id: Schema.String }),
]);
/** What a front end sends on a session's socket. */
export type SessionRequest = typeof SessionRequest.Type;

/**
 * What a session's socket carries to a front end, as JSON text: every
 * `SessionEvent`, and a `reply` to each request, with an `error` when the
 * session could not carry it out.
 */
export const SessionFrame = Schema.Union([
  ...SessionEvent.members,
  Schema.Struct({
    type: Schema.Literal("reply"),
    /** The request this answers. */
    id: Schema.String,
    error: Schema.optional(Schema.String),
  }),
]);
/** What a session's socket carries to a front end. */
export type SessionFrame = typeof SessionFrame.Type;

/**
 * What a session's socket is kept with, across its object's hibernation:
 * the session it follows, the last item it was sent, and what it may do.
 *
 * @internal
 */
export const SessionSocket = Schema.Struct({
  /** Names the socket among its object's, across hibernation. */
  id: Schema.String,
  key: Schema.String,
  after: Schema.Number,
  allow: Schema.Array(SessionAction),
});
/** @internal */
export type SessionSocket = typeof SessionSocket.Type;

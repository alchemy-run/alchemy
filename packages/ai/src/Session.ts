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

/** One tool call that has not been stored as a `tool` item yet. */
export const LiveTool = Schema.Struct({
  /** The call's id: its `tool` item carries it as `callId`. */
  callId: Schema.String,
  name: Schema.String,
  /**
   * `pending` is called and not started, and `running` is started. `waiting`
   * is started and parked on something outside it: an approval, a timer, a
   * task it handed off. `done` has ended and is not stored: a call a tool
   * made is never stored, and stays `done` until the tool that made it ends.
   */
  status: Schema.Literals(["pending", "running", "waiting", "done"]),
  /** What the call was made with, as far as the model has written it. */
  input: Schema.optional(Schema.Unknown),
  /** What the tool has printed so far. A harness keeps the end of a long output. */
  output: Schema.optional(Schema.String),
  /** The call that made this one, when a tool called it (a code mode program's calls). */
  parent: Schema.optional(Schema.String),
  /** Whether a `done` call failed, where the harness says. */
  isError: Schema.optional(Schema.Boolean),
});
/** One tool call that has not been stored as a `tool` item yet. */
export type LiveTool = typeof LiveTool.Type;

/**
 * What a working session has not stored yet: the answer as far as the model
 * has written it, and the tool calls that are running. It is a snapshot, so
 * each one replaces the last, and none of it is in `history`. A harness
 * updates it a few times a second, not on every token.
 */
export const SessionLive = Schema.Struct({
  /** The answer so far. Empty until the model writes some. */
  text: Schema.String,
  /** The model's reasoning so far, where the model shows it. */
  reasoning: Schema.optional(Schema.String),
  /** The calls of the current answer that have no `tool` item yet, in call order. */
  tools: Schema.Array(LiveTool),
  /**
   * The model's request failed and is tried again: nothing is written until
   * then. `at` is when, in milliseconds since the epoch, where the harness says.
   */
  retry: Schema.optional(
    Schema.Struct({ error: Schema.String, at: Schema.optional(Schema.Number) }),
  ),
  /** The session is summarizing its context to make room, and writes nothing meanwhile. */
  compacting: Schema.optional(Schema.Boolean),
});
/** What a working session has not stored yet. */
export type SessionLive = typeof SessionLive.Type;

/**
 * Why a session's newest turn ended without an answer. `error` is a failure
 * of the model or the harness, `interrupted` a turn that was stopped, and
 * `limit` one that ran out of the tool rounds it may take.
 */
export const SessionFailure = Schema.Struct({
  reason: Schema.Literals(["error", "interrupted", "limit"]),
  /** What the harness says about it: the model's error, what was cut off. */
  message: Schema.optional(Schema.String),
});
/** Why a session's newest turn ended without an answer. */
export type SessionFailure = typeof SessionFailure.Type;

/** Where a session stands: whether it is working on a turn, and what is queued for it. */
export const SessionState = Schema.Struct({
  status: SessionStatus,
  queued: Schema.Array(QueuedMessage),
  /** Why the newest turn ended without an answer. Absent once a turn starts, or answers. */
  failure: Schema.optional(SessionFailure),
  /** What the turn that is running has not stored yet. Absent when there is none of it. */
  live: Schema.optional(SessionLive),
});
/** Where a session stands: whether it is working on a turn, and what is queued for it. */
export type SessionState = typeof SessionState.Type;

/**
 * What a session reports. `status` says whether it is working and what is
 * queued: it is the first event of every `events` stream, and is sent again
 * whenever either changes. One that goes `idle` with a `failure` says why
 * the turn has no answer. `item` is a transcript item, stored and numbered.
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
    failure: Schema.optional(SessionFailure),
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

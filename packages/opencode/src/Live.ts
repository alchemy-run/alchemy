/**
 * What an OpenCode session has in flight, as a session reports it: read
 * from the events of OpenCode's session log.
 *
 * @module
 */
import type {
  SessionEntry,
  SessionEvent,
  SessionFailure,
  SessionLive,
} from "@alchemy.run/ai/Session";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";

/** One event of a session's log. */
export interface LogEvent {
  readonly type: string;
  readonly durable?: { readonly seq: number };
  readonly data?: { readonly [key: string]: any };
}

/** What a session's log says is in flight, and why its newest turn has no answer. */
export interface Flight {
  readonly live: SessionLive;
  readonly failure: SessionFailure | undefined;
}

/**
 * Reads a session's log into what its running turn has not stored yet: the
 * text and reasoning the model is writing, the tool calls that have no
 * result, a request that is tried again, a compaction. The text comes from
 * events OpenCode does not store, so a log read from storage has none of it.
 */
export const inFlight = () => {
  let text = "";
  let reasoning = "";
  let retry: SessionLive["retry"];
  let compacting = false;
  let failure: SessionFailure | undefined;
  const tools = new Map<string, { name: string; status: "pending" | "running"; input?: unknown }>();
  return (event: LogEvent): Flight => {
    const data = event.data ?? {};
    switch (event.type) {
      case "session.execution.started":
        failure = undefined;
        break;
      case "session.text.started":
      case "session.text.ended":
        text = "";
        retry = undefined;
        break;
      case "session.text.delta":
        text += String(data.delta ?? "");
        break;
      case "session.reasoning.started":
      case "session.reasoning.ended":
        reasoning = "";
        retry = undefined;
        break;
      case "session.reasoning.delta":
        reasoning += String(data.delta ?? "");
        break;
      case "session.tool.input.started":
        retry = undefined;
        tools.set(data.id, { name: data.name, status: "pending" });
        break;
      case "session.tool.called":
        tools.set(data.id, {
          name: tools.get(data.id)?.name ?? "",
          status: "running",
          input: data.input,
        });
        break;
      case "session.tool.success":
      case "session.tool.failed":
        tools.delete(data.id);
        break;
      case "session.retry.scheduled":
        retry = {
          error: String(data.error?.message ?? ""),
          ...(typeof data.at === "number" ? { at: data.at } : {}),
        };
        break;
      case "session.compaction.started":
        compacting = true;
        break;
      case "session.compaction.ended":
      case "session.compaction.failed":
        compacting = false;
        break;
      case "session.execution.succeeded":
      case "session.execution.failed":
      case "session.execution.interrupted":
        text = "";
        reasoning = "";
        retry = undefined;
        compacting = false;
        tools.clear();
        failure =
          event.type === "session.execution.failed"
            ? {
                reason: "error",
                ...(typeof data.error?.message === "string" ? { message: data.error.message } : {}),
              }
            : event.type === "session.execution.interrupted"
              ? { reason: "interrupted" }
              : undefined;
        break;
    }
    return {
      live: {
        text,
        ...(reasoning === "" ? {} : { reasoning }),
        tools: [...tools].map(([callId, tool]) => ({ callId, ...tool })),
        ...(retry === undefined ? {} : { retry }),
        ...(compacting ? { compacting } : {}),
      },
      failure,
    };
  };
};

/** Whether a snapshot says anything: a session that has none of it reports no `live`. */
export const says = (live: SessionLive) =>
  live.text !== "" ||
  live.reasoning !== undefined ||
  live.tools.length > 0 ||
  live.retry !== undefined ||
  live.compacting === true;

type Status = Extract<SessionEvent, { type: "status" }>;

/**
 * Reads a followed log into a session's events. `status` asks OpenCode
 * whether the session is working; `fold` reads an event into the transcript
 * item it stores, and says whether it may have changed the status.
 *
 * The log replays what is stored before it is live. Until then only items
 * are reported; once it is, where the session stands and what the stored
 * events left in flight (a tool that is still running), then every change.
 */
export const logReader = <E, R>(options: {
  readonly after: number;
  /**
   * What the stored log leaves in flight, read before the log is followed:
   * with it, the first status already says why the newest turn has no answer.
   */
  readonly standing?: Flight;
  readonly status: Effect.Effect<Status, E, R>;
  readonly fold: (
    event: LogEvent,
  ) => { readonly entry?: SessionEntry; readonly status?: true } | undefined;
}) => {
  const flight = inFlight();
  let synced = false;
  let last = "";
  let lastLive = "";
  let flying: Flight = options.standing ?? { live: { text: "", tools: [] }, failure: undefined };
  const status = Effect.map(options.status, (asked): Array<SessionEvent> => {
    const next: Status =
      asked.status === "idle" && flying.failure !== undefined
        ? { ...asked, failure: flying.failure }
        : asked;
    const key = JSON.stringify(next);
    if (key === last) return [];
    last = key;
    return [next];
  });
  /** What is in flight, when it is not what was last reported. */
  const moved = (): Array<SessionEvent> => {
    const key = JSON.stringify(flying.live);
    if (key === lastLive) return [];
    lastLive = key;
    return [{ type: "live", ...flying.live }];
  };
  return {
    /** Where the session stands as the read starts. */
    first: status,
    on: (event: LogEvent): Effect.Effect<Array<SessionEvent>, E, R> =>
      Effect.gen(function* () {
        // Everything stored has been read: what follows is live.
        if (event.type === "log.synced") {
          synced = true;
          return [...(yield* status), ...moved()];
        }
        const folded = options.fold(event);
        const events: Array<SessionEvent> = [];
        if (folded?.entry !== undefined && folded.entry.seq > options.after) {
          events.push({ type: "item", ...folded.entry });
        }
        // What is in flight follows the item stored with it.
        flying = flight(event);
        if (synced) events.push(...moved());
        if (synced && folded?.status === true) events.push(...(yield* status));
        return events;
      }),
  };
};

/** How often a reader is sent the answer so far, and the most events one such moment holds. */
const LIVE_EVERY = Duration.millis(100);
const LIVE_BATCH = 256;

/** Everything of a `live` event but what the model has written. */
const besidesText = (event: Extract<SessionEvent, { type: "live" }>) =>
  JSON.stringify({ ...event, text: "", reasoning: undefined });

/**
 * OpenCode reports every token. A reader is sent the answer so far a few
 * times a second: of the snapshots of one moment that differ only in what
 * is written, the last. Any other change (a tool, a retry) is always
 * reported, however short it lasts.
 */
export const throttled = <E, R>(
  events: Stream.Stream<SessionEvent, E, R>,
): Stream.Stream<SessionEvent, E, R> =>
  Stream.suspend(() => {
    let sent = besidesText({ type: "live", text: "", tools: [] });
    return events.pipe(
      Stream.groupedWithin(LIVE_BATCH, LIVE_EVERY),
      Stream.flatMap((batch) => {
        const last = batch.findLastIndex((event) => event.type === "live");
        return Stream.fromIterable(
          batch.filter((event, index) => {
            if (event.type !== "live") return true;
            const rest = besidesText(event);
            const changed = rest !== sent;
            if (changed || index === last) sent = rest;
            return changed || index === last;
          }),
        );
      }),
    );
  });

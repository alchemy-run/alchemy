/**
 * What an OpenCode session has in flight, as a session reports it: read
 * from the events of OpenCode's session log.
 *
 * @module
 */
import type {
  SessionEntry,
  SessionEvent,
  SessionLive,
  SessionUsage,
  StopReason,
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

/** How a session's newest turn ended. */
export interface Stopped {
  readonly stopReason: StopReason;
  /** What OpenCode says of a turn that ended in `error`. */
  readonly error?: string;
}

/** The type of the error OpenCode ends a turn with when its answer never fit the output limit. */
export const OUTPUT_LIMIT = "output-limit";

/** How an answer ended, by how the model ended its last step. */
export const stopOfFinish = (finish: string | undefined): "end_turn" | "max_tokens" | "refusal" =>
  finish === "length" ? "max_tokens" : finish === "content-filter" ? "refusal" : "end_turn";

/** What a session's log says is in flight, and how its newest turn ended. */
export interface Flight {
  readonly live: SessionLive;
  /** Absent while a turn runs, and before the first. */
  readonly stopped: Stopped | undefined;
  /** How full the context is, as of the newest step of a model whose window is known. */
  readonly usage?: SessionUsage;
}

/** Nothing in flight, and no turn yet. */
export const NOTHING: Flight = { live: { text: "", tools: [] }, stopped: undefined };

/** What a reader is told while a failed request waits to be sent again. */
export const RETRYING = "Trying again";

/**
 * Reads a session's log into what its running turn has not stored yet: the
 * text and reasoning the model is writing, the tool calls that have no
 * result, a request that is tried again, a compaction. The text comes from
 * events OpenCode does not store, so a log read from storage has none of
 * it, and a read that starts in the middle of a part has none of that part:
 * half of what was written would be wrong, where none is only late.
 *
 * `sizeOf` gives the context window of a model by its name, for `usage`.
 */
export const inFlight = (sizeOf: (model: string) => number | undefined = () => undefined) => {
  let text = "";
  let reasoning = "";
  // Whether the start of the part being written was read.
  let writing = false;
  let thinking = false;
  let model: string | undefined;
  let finish: string | undefined;
  let usage: SessionUsage | undefined;
  let notice: SessionLive["notice"];
  let compaction: SessionLive["compaction"];
  let stopped: Stopped | undefined;
  const tools = new Map<
    string,
    { name: string; status: "pending" | "in_progress"; input?: unknown }
  >();
  return (event: LogEvent): Flight => {
    const data = event.data ?? {};
    switch (event.type) {
      case "session.execution.started":
        stopped = undefined;
        break;
      case "session.text.started":
      case "session.text.ended":
        text = "";
        writing = event.type === "session.text.started";
        notice = undefined;
        break;
      case "session.text.delta":
        if (writing) text += String(data.delta ?? "");
        break;
      case "session.reasoning.started":
      case "session.reasoning.ended":
        reasoning = "";
        thinking = event.type === "session.reasoning.started";
        notice = undefined;
        break;
      case "session.reasoning.delta":
        if (thinking) reasoning += String(data.delta ?? "");
        break;
      case "session.step.started":
        if (typeof data.model?.id === "string") model = data.model.id;
        break;
      case "session.step.ended": {
        finish = typeof data.finish === "string" ? data.finish : undefined;
        const tokens = data.tokens;
        const used =
          Number(tokens?.input ?? 0) +
          Number(tokens?.output ?? 0) +
          Number(tokens?.cache?.read ?? 0) +
          Number(tokens?.cache?.write ?? 0);
        const size = model === undefined ? undefined : sizeOf(model);
        if (used > 0 && size !== undefined) usage = { used, size };
        break;
      }
      case "session.tool.input.started":
        notice = undefined;
        tools.set(data.id, { name: data.name, status: "pending" });
        break;
      case "session.tool.called":
        tools.set(data.id, {
          name: tools.get(data.id)?.name ?? "",
          status: "in_progress",
          input: data.input,
        });
        break;
      case "session.tool.success":
      case "session.tool.failed":
        tools.delete(data.id);
        break;
      case "session.retry.scheduled":
        notice = {
          title: RETRYING,
          severity: "warning",
          ...(typeof data.error?.message === "string" ? { description: data.error.message } : {}),
        };
        break;
      case "session.compaction.started":
        compaction = { status: "in_progress" };
        break;
      case "session.compaction.ended":
        compaction = undefined;
        break;
      case "session.compaction.failed":
        compaction = {
          status: "failed",
          ...(typeof data.error?.message === "string" ? { error: data.error.message } : {}),
        };
        break;
      case "session.execution.succeeded":
      case "session.execution.failed":
      case "session.execution.interrupted":
        text = "";
        reasoning = "";
        notice = undefined;
        compaction = undefined;
        writing = false;
        thinking = false;
        tools.clear();
        stopped =
          event.type === "session.execution.failed"
            ? data.error?.type === OUTPUT_LIMIT
              ? { stopReason: "max_tokens" }
              : {
                  stopReason: "error",
                  ...(typeof data.error?.message === "string" ? { error: data.error.message } : {}),
                }
            : event.type === "session.execution.interrupted"
              ? { stopReason: "cancelled" }
              : { stopReason: stopOfFinish(finish) };
        break;
    }
    return {
      live: {
        text,
        ...(reasoning === "" ? {} : { reasoning }),
        tools: [...tools].map(([callId, tool]) => ({ callId, ...tool })),
        ...(notice === undefined ? {} : { notice }),
        ...(compaction === undefined ? {} : { compaction }),
      },
      stopped,
      ...(usage === undefined ? {} : { usage }),
    };
  };
};

/**
 * What the model is writing, as OpenCode says it: these events reach a
 * reader of its event bus, and only the start and the end of a part are
 * also in the session's log. A reader takes all of them from the bus, so
 * each piece arrives after the start of its part and before its end.
 */
export const WRITING: ReadonlyArray<string> = [
  "session.text.started",
  "session.text.delta",
  "session.text.ended",
  "session.reasoning.started",
  "session.reasoning.delta",
  "session.reasoning.ended",
];

/** Whether a snapshot says anything: a session that has none of it reports no `live`. */
export const says = (live: SessionLive) =>
  live.text !== "" ||
  live.reasoning !== undefined ||
  live.tools.length > 0 ||
  live.notice !== undefined ||
  live.compaction !== undefined;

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
   * with it, the first status already says how the newest turn ended.
   */
  readonly standing?: Flight;
  readonly status: Effect.Effect<Status, E, R>;
  /** The context window of a model, by its name. */
  readonly sizeOf?: (model: string) => number | undefined;
  readonly fold: (
    event: LogEvent,
  ) => { readonly entry?: SessionEntry; readonly status?: true } | undefined;
}) => {
  const flight = inFlight(options.sizeOf);
  let synced = false;
  let last = "";
  let lastLive = "";
  let flying: Flight = options.standing ?? NOTHING;
  const status = Effect.map(options.status, (asked): Array<SessionEvent> => {
    const next: Status = {
      ...asked,
      ...(asked.status === "idle" ? flying.stopped : {}),
      ...(flying.usage === undefined ? {} : { usage: flying.usage }),
    };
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
    /** An event of OpenCode's bus that says what the model is writing: one of {@link WRITING}. */
    written: (event: LogEvent): Array<SessionEvent> => {
      flying = flight(event);
      return synced ? moved() : [];
    },
    /** An event of the session's log. */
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
        // What is in flight follows the item stored with it. What the model
        // is writing is read from the bus, in the order it is written.
        if (!WRITING.includes(event.type)) flying = flight(event);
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

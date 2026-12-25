import type { SessionEntry } from "@alchemy.run/ai/Session";
import type { Contracts } from "nanocode-ts";
import { agentEvent, isPrompt, type RequestIds } from "./history.ts";
import type { SplitLog } from "./splitLog.ts";

/** Asks the session object's `metrics` route for its {@link Live} events instead. */
export const liveQuery = "?alchemy=live";

/** A place in the live feed of one instance of the session object. */
export interface FeedPosition {
  id: string;
  seq: number;
}

/** What a reader goes on from: the events of the last turns, up to a place in the feed. */
export interface Live {
  position: FeedPosition;
  rows: Contracts.LoggedEvent[];
}

/**
 * What the runner published to this instance of the session object. The log holds a
 * turn's events only once its runner commits them, often when the turn is over.
 */
export class Feed {
  private readonly id = crypto.randomUUID();
  private seq = 0;
  private shift = 0;
  private rows: Contracts.LoggedEvent[] = [];

  /**
   * Keep the last two turns: the running one, and the one before while the log takes it in.
   * Returns the events with numbers that only grow. The runner's own start over when it
   * reopens a session, and the SDK's live feed then drops what comes under old numbers.
   * They stay the runner's own until then: the SDK's client resumes a turn with those.
   */
  add(events: Contracts.LoggedEvent[]) {
    return events.map((event) => {
      if (event.seq <= 0) return event;
      if (event.seq + this.shift <= this.seq) this.shift = this.seq + 1 - event.seq;
      this.seq = event.seq + this.shift;
      const id = event.request_id;
      const type = agentEvent(event)?.type;
      if (id && type && !type.endsWith(".delta")) {
        const last = this.rows.at(-1)?.request_id;
        if (last && last !== id) this.rows = this.rows.filter((row) => row.request_id === last);
        this.rows.push(event);
      }
      return { ...event, seq: this.seq };
    });
  }

  read(): Live {
    return { position: { id: this.id, seq: this.seq }, rows: this.rows };
  }
}

/**
 * How many of the log's rows, read from the end of a turn, belong to turns that are over.
 * Turns run one at a time, so one that never said how it ended is over when the next starts.
 */
export function over(rows: Contracts.LoggedEvent[]) {
  let end = 0;
  rows.forEach((row, at) => {
    const type = agentEvent(row)?.type;
    if (type === "run.completed" || type === "run.failed") end = at + 1;
    if (type === "run.started") {
      const first = rows.findIndex(({ request_id }) => request_id === row.request_id);
      end = Math.max(end, first);
    }
  });
  return end;
}

/**
 * Add the turns that are not over to a log of those that are, and return their items. A
 * turn is taken from the feed if that has its start, else as far as it was `logged`: the
 * two number and shape the same event differently, so they can't be joined.
 */
export function takeRunning(
  log: SplitLog,
  live: Contracts.LoggedEvent[],
  logged: Contracts.LoggedEvent[],
  finished: RequestIds,
): SessionEntry[] {
  const rows = live.filter((row) => !finished.has(row.request_id!));
  const whole = new Set(rows.filter(isPrompt).map((row) => row.request_id));
  const known = new Set(logged.map((row) => row.request_id));
  const running = [
    ...logged.filter((row) => !whole.has(row.request_id)),
    ...rows.filter((row) => whole.has(row.request_id) || !known.has(row.request_id)),
  ];
  const updates = running.flatMap((event) => log.accept(event));
  // An object that restarted during a turn knows of it only from what came after.
  log.partial = rows.some((row) => !whole.has(row.request_id));
  const last = running.at(-1)?.request_id;
  if (last && !log.knows(last)) log.active ??= last;
  return updates.flatMap((update) =>
    update.type === "item" ? [{ seq: update.seq, item: update.item }] : [],
  );
}

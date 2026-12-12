import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Effect from "effect/Effect";

/**
 * What the Worker keeps of each tenant log entry. Auth0 log entries also
 * carry IP addresses, user agents and locations: the Worker keeps only
 * these fields.
 */
export interface LogEntry {
  /** ID of the log entry. Auth0 may deliver an entry more than once. */
  logId: string;
  /** Event code, e.g. `feccft` (failed client credentials exchange). */
  type: string;
  /** When it happened. */
  date: string | undefined;
  /** What happened, e.g. `Unauthorized`. */
  description: string | undefined;
  /** The application involved, when there is one. */
  clientId: string | undefined;
}

/** The most recent entries kept. */
const KEEP = 200;

/**
 * One Durable Object keeps the latest log entries, newest first. A
 * redelivered entry replaces its earlier copy.
 */
export default class LogBook extends Cloudflare.DurableObject<LogBook>()(
  "LogBook",
  Effect.gen(function* () {
    const state = yield* Cloudflare.DurableObjectState;
    return Effect.gen(function* () {
      return {
        record: Effect.fn(function* (batch: LogEntry[]) {
          const ids = new Set(batch.map((entry) => entry.logId));
          const entries = (yield* state.storage.get<LogEntry[]>("entries")) ?? [];
          yield* state.storage.put(
            "entries",
            [...batch.reverse(), ...entries.filter((entry) => !ids.has(entry.logId))].slice(
              0,
              KEEP,
            ),
          );
        }),
        list: () =>
          state.storage.get<LogEntry[]>("entries").pipe(Effect.map((entries) => entries ?? [])),
      };
    });
  }),
) {}

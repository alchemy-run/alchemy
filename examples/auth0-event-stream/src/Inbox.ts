import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Effect from "effect/Effect";

/** What the Worker keeps of each event Auth0 delivers. */
export interface ReceivedEvent {
  /** CloudEvent ID (`evt_…`). Auth0 may deliver an event more than once. */
  id: string;
  /** Event type, e.g. `user.created`. */
  type: string;
  /** When the event happened, as Auth0 reports it. */
  time: string | undefined;
  /** The user the event is about, when it is about one. */
  userId: string | undefined;
}

/** The most recent events kept. */
const KEEP = 100;

/**
 * One Durable Object keeps the latest events, newest first. A redelivered
 * event replaces its earlier copy, so each event ID appears once.
 */
export default class Inbox extends Cloudflare.DurableObject<Inbox>()(
  "Inbox",
  Effect.gen(function* () {
    const state = yield* Cloudflare.DurableObjectState;
    return Effect.gen(function* () {
      return {
        record: Effect.fn(function* (event: ReceivedEvent) {
          const events = (yield* state.storage.get<ReceivedEvent[]>("events")) ?? [];
          yield* state.storage.put(
            "events",
            [event, ...events.filter((existing) => existing.id !== event.id)].slice(0, KEEP),
          );
        }),
        list: () =>
          state.storage.get<ReceivedEvent[]>("events").pipe(Effect.map((events) => events ?? [])),
      };
    });
  }),
) {}

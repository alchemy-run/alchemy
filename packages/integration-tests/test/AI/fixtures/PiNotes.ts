/**
 * A process on Pi, run where the test runs, over whichever `Pi.Storage` the
 * test provides. Its model answers from code, so what the storage holds is
 * all that a case reads.
 */
import * as AI from "@alchemy.run/ai";
import * as Pi from "@alchemy.run/pi";
import { RuntimeContext } from "alchemy/RuntimeContext";
import { LanguageModel, Response } from "effect/ai";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schedule from "effect/Schedule";
import * as Stream from "effect/Stream";

class Canned extends AI.Model<Canned>()("canned") {}

const usage = Response.Usage.make({
  inputTokens: { total: 1, uncached: 1, cacheRead: undefined, cacheWrite: undefined },
  outputTokens: { total: 1, text: 1, reasoning: undefined },
});

/** Answers every message with `Noted.`; one that says SLOW, only after a minute. */
const CannedLive = Canned.layer(
  Layer.effect(
    LanguageModel.LanguageModel,
    LanguageModel.make({
      generateText: () =>
        Effect.succeed([
          { type: "text", text: "Noted." },
          { type: "finish", reason: "stop", usage },
        ]),
      streamText: (options) =>
        Stream.unwrap(
          Effect.as(
            JSON.stringify(options.prompt).includes("SLOW")
              ? Effect.sleep("60 seconds")
              : Effect.void,
            Stream.make<Array<Response.StreamPartEncoded>>(
              { type: "text-start", id: "answer" },
              { type: "text-delta", id: "answer", delta: "Noted." },
              { type: "text-end", id: "answer" },
              { type: "finish", reason: "stop", usage },
            ),
          ),
        ),
    }),
  ),
);

class Notes extends (AI.Process<Notes>()("Notes", { description: "Keep what you are told." })`
  Reply with the single word Noted.
`) {}

/** Words no other text holds, so finding one in a storage says whose transcript is there. */
const KEPT = "MARKER-KEPT-7f3a";
const GONE = "MARKER-GONE-91c2";
const BUSY = "MARKER-BUSY-5d08";
const AGAIN = "MARKER-AGAIN-e6b4";
const LATE = "MARKER-LATE-c0d7";

const markers = { KEPT, GONE, BUSY, AGAIN, LATE };

/** Which sessions' messages a storage, read whole, holds. */
export type Held = Record<keyof typeof markers, boolean>;

const heldIn = (stored: string): Held => ({
  KEPT: stored.includes(KEPT),
  GONE: stored.includes(GONE),
  BUSY: stored.includes(BUSY),
  AGAIN: stored.includes(AGAIN),
  LATE: stored.includes(LATE),
});

/** What deleting sessions left behind. */
export interface Deleted {
  /** The storage with two sessions answered. */
  readonly before: Held;
  /** After one of them was deleted. */
  readonly after: Held;
  /** The deleted key, read through its process. */
  readonly history: number;
  readonly status: string;
  /** A session that was working when it was deleted: where it stood, and how long the delete took. */
  readonly busy: { readonly was: string; readonly millis: number; readonly held: Held };
  /** A session sent a message while its delete ran, then deleted again. */
  readonly raced: Held;
  /** The deleted key, sent a message again: a session of its own. */
  readonly again: { readonly held: Held; readonly texts: ReadonlyArray<string> };
}

/**
 * Answer two sessions, delete one, delete one that is working, then use the
 * deleted key again. `read` is everything `storage` holds, as text.
 */
export const deleting = (
  storage: Layer.Layer<Pi.Storage>,
  read: Effect.Effect<string>,
): Effect.Effect<Deleted> =>
  Effect.gen(function* () {
    const notes = yield* Notes;
    yield* notes.get("kept").prompt(`Remember ${KEPT}.`);
    yield* notes.get("gone").prompt(`Remember ${GONE}.`);
    const before = heldIn(yield* read);

    yield* notes.delete("gone");
    // A key nobody used, and one already deleted: nothing to do.
    yield* notes.delete("nobody");
    yield* notes.delete("gone");
    const after = heldIn(yield* read);
    const { items } = yield* notes.get("gone").history();
    const { status } = yield* notes.get("gone").status;

    // Its model answers in a minute: it is working when it is deleted.
    yield* notes.get("busy").send(`SLOW ${BUSY}`);
    const was = yield* notes.get("busy").status.pipe(
      Effect.repeat({
        schedule: Schedule.spaced("50 millis"),
        until: (state) => state.status === "working",
        times: 100,
      }),
    );
    const [elapsed] = yield* Effect.timed(notes.delete("busy"));
    const busy = heldIn(yield* read);

    // A message that arrives while a delete runs goes with the session, or
    // starts one the key's next delete removes. Either way nothing of it
    // is left where no delete reaches it.
    yield* notes.get("raced").send(`SLOW ${BUSY}`);
    yield* Effect.all(
      [notes.delete("raced"), Effect.exit(notes.get("raced").send(`SLOW ${LATE}`))],
      { concurrency: "unbounded" },
    );
    yield* notes.delete("raced");
    const raced = heldIn(yield* read);

    yield* notes.get("gone").prompt(`Remember ${AGAIN}.`);
    const again = yield* notes.get("gone").history();
    return {
      before,
      after,
      history: items.length,
      status,
      busy: { was: was.status, millis: Duration.toMillis(elapsed), held: busy },
      raced,
      again: {
        held: heldIn(yield* read),
        texts: again.items.map(({ item }) => (item.type === "tool" ? "" : item.text)),
      },
    };
  }).pipe(
    Effect.provide(
      Layer.mergeAll(Pi.HarnessLive, AI.DefaultModel(Canned), RuntimeContext.phantom).pipe(
        Layer.provideMerge(Layer.mergeAll(CannedLive, storage)),
      ),
    ),
    Effect.orDie,
  ) as Effect.Effect<Deleted>;

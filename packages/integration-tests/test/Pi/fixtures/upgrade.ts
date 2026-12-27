/**
 * A store written by Pi 1.5.0, and what a harness of this version must make
 * of it.
 *
 * `store-1.5.0.json` holds the tables `@alchemy.run/pi` wrote to a SQLite
 * file while it ran on Pi 1.5.0 (SQLite schema version 2). Its process was
 * killed with two runs unfinished. The conversations:
 *
 * - `math`: one answered input, `math-1`, that called `add`.
 * - `phased`: `phase-1` called `advance`, which moved its thread state to `draft`.
 * - `answering`: `cut-1`, killed while the model was answering.
 * - `calling`: `cut-2`, killed while `add` was running.
 */
import * as AI from "@alchemy.run/ai";
import * as Pi from "@alchemy.run/pi";
import { RuntimeContext } from "alchemy/RuntimeContext";
import { LanguageModel, Response } from "effect/ai";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schedule from "effect/Schedule";
import * as Stream from "effect/Stream";
import { Fast } from "./models.ts";
import store from "./store-1.5.0.json" with { type: "json" };
import { Add, AddLive, Advance, Phase } from "./tools.ts";

export type Value = string | number | null;

/** The statements that create the stored tables and indexes in SQLite, in order. */
export const schema: ReadonlyArray<string> = store.schema;

/** Every stored row, as an insert into its table. */
export const rows: ReadonlyArray<{
  readonly table: string;
  readonly columns: ReadonlyArray<string>;
  readonly values: ReadonlyArray<Value>;
}> = Object.entries(store.tables).flatMap(([table, { columns, rows }]) =>
  (rows as ReadonlyArray<ReadonlyArray<Value>>).map((values) => ({ table, columns, values })),
);

/** The submission `math-1` settled as when 1.5.0 answered it. */
export const MATH_SUBMISSION = Number(
  rows.find(({ table, values }) => table === "pi_submissions" && values.includes('"math-1"'))!
    .values[0],
);

const usage = Response.Usage.make({
  inputTokens: { total: 1, uncached: 1, cacheRead: undefined, cacheWrite: undefined },
  outputTokens: { total: 1, text: 1, reasoning: undefined },
});

/** Answers every request with `Done.`, so what the store holds is all a case reads. */
const FastLive = Fast.layer(
  Layer.effect(
    LanguageModel.LanguageModel,
    LanguageModel.make({
      generateText: () => Effect.succeed([]),
      streamText: () =>
        Stream.make<Array<Response.StreamPartEncoded>>(
          { type: "text-start", id: "answer" },
          { type: "text-delta", id: "answer", delta: "Done." },
          { type: "text-end", id: "answer" },
          { type: "finish", reason: "stop", usage },
        ),
    }),
  ),
);

/** Open the store restored in `storage`, let its unfinished runs end, and read every conversation. */
export const upgraded = (storage: Layer.Layer<Pi.Storage>) =>
  Effect.gen(function* () {
    const harness = yield* Pi.Harness({ models: [Fast], tools: [Add, Advance] });
    const conversations = Object.keys(yield* harness.listConversations).sort();

    // The alarm an evictable instance's host fires: Pi waits before it asks a
    // model again, and only a long-lived process has a timer of its own.
    const raw = yield* harness.raw;
    yield* Effect.sync(() => raw.resume()).pipe(
      Effect.repeat(Schedule.spaced("1 second")),
      Effect.forkScoped,
    );
    const settle = Effect.fn(function* (name: string, content: string, requestId: string) {
      const conversation = yield* harness.conversationByName(name);
      // The stored request id finds the stored submission: nothing is asked twice.
      const submission = yield* conversation.submit({ type: "input", content, requestId });
      const { status } = yield* submission.wait;
      const { messages } = yield* conversation.context;
      return {
        submission: Number(submission.id),
        status,
        messages: messages.flatMap((message) =>
          message.role === "system"
            ? []
            : [
                `${message.role}: ${
                  typeof message.content === "string"
                    ? message.content
                    : message.content
                        .map((part) =>
                          part.type === "text"
                            ? part.text
                            : part.type === "toolCall"
                              ? part.name
                              : part.type,
                        )
                        .join("")
                }`,
              ],
        ),
      };
    });
    const math = "What is 2 + 3? Call the add tool, then reply with its sum.";
    const phased = yield* harness.conversationByName("phased");
    return {
      conversations,
      math: yield* settle("math", math, "math-1"),
      phase: (yield* phased.state(Phase)).phase,
      answering: yield* settle("answering", "Reply with just the word ready.", "cut-1"),
      calling: yield* settle(
        "calling",
        "What is 40 + 2? Call the add tool, then reply with its sum.",
        "cut-2",
      ),
      next: yield* settle("math", "Thanks.", "math-2"),
    };
  }).pipe(
    Effect.scoped,
    Effect.provide(Layer.mergeAll(FastLive, AddLive, storage, RuntimeContext.phantom)),
  );

/** What `upgraded` must read, on any storage. */
export const UPGRADED = {
  conversations: ["answering", "calling", "math", "phased"],
  math: {
    submission: MATH_SUBMISSION,
    status: "done",
    messages: [
      "user: What is 2 + 3? Call the add tool, then reply with its sum.",
      "assistant: add",
      'toolResult: {"sum":1005}',
      "assistant: The sum is 1005.",
    ],
  },
  phase: "draft",
  // Cut off while its model was answering: asked again.
  answering: {
    status: "done",
    messages: ["user: Reply with just the word ready.", "assistant: Done."],
  },
  // Cut off while `add`, which is safe to replay, was running: run again.
  calling: {
    status: "done",
    messages: [
      "user: What is 40 + 2? Call the add tool, then reply with its sum.",
      "assistant: add",
      'toolResult: {"sum":1042}',
      "assistant: Done.",
    ],
  },
  next: { status: "done" },
};

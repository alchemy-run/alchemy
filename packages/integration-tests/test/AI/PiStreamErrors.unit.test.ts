import { makeProvider } from "@alchemy.run/pi/internal/provider";
import { describe, expect, test } from "@alchemy.run/test";
import { RuntimeContext } from "alchemy/RuntimeContext";
import { AiError, LanguageModel, type Response } from "effect/ai";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";

const tags = ["unit", "provider:pi"];
type Transcript = Parameters<ReturnType<typeof makeProvider>["streamSimple"]>[1];

const terminal = (
  parts: Stream.Stream<Response.StreamPartEncoded, AiError.AiError>,
  signal?: AbortSignal,
) =>
  Effect.gen(function* () {
    const model = yield* LanguageModel.make({
      generateText: () => Effect.die("unused"),
      streamText: () => parts,
    });
    const run = Effect.runPromiseExitWith(
      Context.make(RuntimeContext, {
        Type: "test",
        id: "test",
        env: {},
        get: () => Effect.die("unused"),
        set: () => Effect.die("unused"),
      }),
    );
    const provider = makeProvider("test", model, (request, signal) => run(request, { signal }));
    const messages: Transcript["messages"] = [{ role: "user", content: "Hi", timestamp: 0 }];
    const events = provider.streamSimple(provider.getModels()[0]!, { messages } as Transcript, {
      signal,
    });
    return yield* Effect.promise(async () => {
      for await (const event of events) {
        if (event.type === "done" || event.type === "error") return event;
      }
      throw new Error("Pi emitted no terminal event");
    });
  });

const text: Response.StreamPartEncoded[] = [
  { type: "text-start", id: "t" },
  { type: "text-delta", id: "t", delta: "Partial" },
  { type: "text-end", id: "t" },
];
const call: Response.StreamPartEncoded = { type: "tool-call", id: "c", name: "lookup", params: {} };
const finish = (reason: Response.FinishReason): Response.FinishPartEncoded => ({
  type: "finish",
  reason,
  usage: { inputTokens: {}, outputTokens: {} },
});

describe("Pi Effect model stream completion", { tags }, () => {
  test.effect("an error finish preserves partial text and the provider's stop reason", () =>
    Effect.gen(function* () {
      const event = yield* terminal(Stream.fromIterable([...text, finish("error")]));
      expect(event).toMatchObject({
        type: "error",
        reason: "error",
        error: {
          stopReason: "error",
          rawStopReason: "error",
          content: [{ type: "text", text: "Partial" }],
          errorMessage: "The model finished with an error",
        },
      });
    }),
  );

  for (const [kind, parts] of [
    ["text", text],
    ["a tool call", [call]],
  ] as const) {
    test.effect(`${kind} cannot stand in for a missing finish`, () =>
      Effect.gen(function* () {
        const event = yield* terminal(Stream.fromIterable(parts));
        expect(event).toMatchObject({
          type: "error",
          reason: "error",
          error: {
            stopReason: "error",
            errorMessage: expect.stringContaining("ended without a finish"),
          },
        });
      }),
    );
  }

  test.effect("a failed request keeps the provider status and message", () =>
    Effect.gen(function* () {
      const event = yield* terminal(
        Stream.fail(
          AiError.make({
            module: "test",
            method: "streamText",
            reason: new AiError.InternalProviderError({
              description: "upstream unavailable",
              http: { response: { status: 503, headers: {} } },
            }),
          }),
        ),
      );
      expect(event).toMatchObject({
        type: "error",
        error: { errorMessage: expect.stringMatching(/HTTP 503.*upstream unavailable/) },
      });
    }),
  );

  test.effect("an aborted request stays aborted", () =>
    Effect.gen(function* () {
      const event = yield* terminal(Stream.never, AbortSignal.abort());
      expect(event).toMatchObject({
        type: "error",
        reason: "aborted",
        error: { stopReason: "aborted" },
      });
    }),
  );

  test.effect("a finished tool call completes normally", () =>
    Effect.gen(function* () {
      const event = yield* terminal(Stream.fromIterable([call, finish("tool-calls")]));
      expect(event).toMatchObject({
        type: "done",
        reason: "toolUse",
        message: { stopReason: "toolUse" },
      });
    }),
  );

  test.effect("content filtering remains a refusal on a completed answer", () =>
    Effect.gen(function* () {
      const event = yield* terminal(Stream.succeed(finish("content-filter")));
      expect(event).toMatchObject({
        type: "done",
        reason: "stop",
        message: { stopReason: "stop", rawStopReason: "content-filter" },
      });
    }),
  );
});

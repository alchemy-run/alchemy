import { makeProvider } from "@alchemy.run/pi/internal/provider";
import { describe, expect, test } from "@alchemy.run/test";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import { LanguageModel, type Tool } from "effect/ai";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";

const tags = ["unit", "provider:pi"];

type Provider = ReturnType<typeof makeProvider>;
type TranscriptContext = Parameters<Provider["stream"]>[1];
type Message = TranscriptContext["messages"][number];

const tool = (name: string, description: string) => ({
  name,
  description,
  parameters: { type: "object", properties: {} },
});

const toolsOffered = (messages: ReadonlyArray<Message>) =>
  Effect.gen(function* () {
    const offered: Array<ReadonlyArray<Tool.Any>> = [];
    const languageModel = yield* LanguageModel.make({
      generateText: () => Effect.die("only streamed"),
      streamText: (options) => {
        offered.push(options.tools);
        return Stream.make({
          type: "finish",
          reason: "stop",
          usage: {
            inputTokens: { total: 0, uncached: 0, cacheRead: undefined, cacheWrite: undefined },
            outputTokens: { total: 0, text: 0, reasoning: undefined },
          },
        });
      },
    });
    const provider = makeProvider(
      "scripted",
      languageModel,
      <A, E>(effect: Effect.Effect<A, E, RuntimeContext>) =>
        // The model's Effect needs nothing from where a harness runs it.
        Effect.runPromiseExit(effect as Effect.Effect<A, E>),
    );
    const [model] = provider.getModels();
    yield* Effect.promise(() =>
      provider.stream(model!, { messages: [...messages] } as unknown as TranscriptContext).result(),
    );
    return offered[0]!.map((offer) => ({ name: offer.name, description: offer.description }));
  });

describe("the tools Pi's provider offers the model", { tags }, () => {
  test.effect("a redeclared tool is offered with its new definition", () =>
    Effect.gen(function* () {
      const offered = yield* toolsOffered([
        {
          role: "system",
          content: "You help.",
          toolsAdded: [tool("lookup", "Look a word up."), tool("wait", "Wait a while.")],
          timestamp: 0,
        },
        { role: "user", content: "Look it up.", timestamp: 1 },
        // Pi writes a changed tool as one message that removes it and adds
        // it back (pi-ai's getToolStateChanges).
        {
          role: "system",
          content: "",
          toolsRemoved: [{ name: "lookup" }],
          toolsAdded: [tool("lookup", "Look a word up, in any language.")],
          timestamp: 2,
        },
      ] as unknown as ReadonlyArray<Message>);
      expect(offered).toEqual([
        { name: "wait", description: "Wait a while." },
        { name: "lookup", description: "Look a word up, in any language." },
      ]);
    }),
  );

  test.effect("a removed tool is not offered", () =>
    Effect.gen(function* () {
      const offered = yield* toolsOffered([
        {
          role: "system",
          content: "You help.",
          toolsAdded: [tool("lookup", "Look a word up."), tool("wait", "Wait a while.")],
          timestamp: 0,
        },
        { role: "system", content: "", toolsRemoved: [{ name: "wait" }], timestamp: 1 },
        { role: "user", content: "Look it up.", timestamp: 2 },
      ] as unknown as ReadonlyArray<Message>);
      expect(offered).toEqual([{ name: "lookup", description: "Look a word up." }]);
    }),
  );
});

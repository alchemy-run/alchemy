import { API, makeProvider } from "@alchemy.run/pi/internal/provider";
import { describe, expect, test } from "@alchemy.run/test";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import { LanguageModel, type Prompt, Response } from "effect/ai";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";

const tags = ["unit", "provider:pi"];

type Provider = ReturnType<typeof makeProvider>;
type TranscriptContext = Parameters<Provider["stream"]>[1];
type Message = TranscriptContext["messages"][number];
type AssistantMessage = Extract<Message, { role: "assistant" }>;

const usage = Response.Usage.make({
  inputTokens: { total: 1, uncached: 1, cacheRead: undefined, cacheWrite: undefined },
  outputTokens: { total: 1, text: 1, reasoning: undefined },
});

const asked: Message = { role: "user", content: "Look it up.", timestamp: 0 };

const answered: Message = {
  role: "toolResult",
  toolCallId: "call-1",
  toolName: "lookup",
  content: [{ type: "text", text: "Found." }],
  isError: false,
  timestamp: 0,
};

const providerOver = (parts: ReadonlyArray<Response.StreamPartEncoded>) =>
  Effect.gen(function* () {
    const prompts: Array<Prompt.Prompt> = [];
    const languageModel = yield* LanguageModel.make({
      generateText: () => Effect.die("only streamed"),
      streamText: (options) => {
        prompts.push(options.prompt);
        return Stream.fromIterable(parts);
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
    const round = (messages: ReadonlyArray<Message>) =>
      Effect.promise(() =>
        provider
          .stream(model!, { messages: [...messages] } as unknown as TranscriptContext)
          .result(),
      );
    return { prompts, round };
  });

const roundTrip = (parts: ReadonlyArray<Response.StreamPartEncoded>) =>
  Effect.gen(function* () {
    const { prompts, round } = yield* providerOver(parts);
    const answer = yield* round([asked]);
    yield* round([asked, answer, answered]);
    return { answer, replayed: replayedOf(prompts[1]!) };
  });

const replayedOf = (prompt: Prompt.Prompt) =>
  prompt.content
    .filter((message) => message.role === "assistant")
    .flatMap((message) => message.content)
    .map((part) => ({ type: part.type, options: part.options }));

const finish: Response.StreamPartEncoded = { type: "finish", reason: "tool-calls", usage };

const call = (metadata?: Response.ProviderMetadata): Array<Response.StreamPartEncoded> => [
  { type: "tool-params-start", id: "call-1", name: "lookup" },
  { type: "tool-params-delta", id: "call-1", delta: "{}" },
  { type: "tool-params-end", id: "call-1" },
  { type: "tool-call", id: "call-1", name: "lookup", params: {}, ...(metadata && { metadata }) },
];

describe("provider metadata on Pi's transcript", { tags }, () => {
  test.effect("Anthropic's thinking signature and redacted thinking are handed back", () =>
    Effect.gen(function* () {
      const signed = { anthropic: { info: { type: "thinking" as const, signature: "sig-1" } } };
      const redacted = {
        anthropic: { info: { type: "redacted_thinking" as const, redactedData: "opaque-1" } },
      };
      const { answer, replayed } = yield* roundTrip([
        { type: "reasoning-start", id: "0" },
        { type: "reasoning-delta", id: "0", delta: "Hm." },
        // Anthropic signs a thinking block on a delta of its own.
        { type: "reasoning-delta", id: "0", delta: "", metadata: signed },
        { type: "reasoning-end", id: "0" },
        { type: "reasoning-start", id: "1", metadata: redacted },
        { type: "reasoning-end", id: "1" },
        ...call(),
        finish,
      ]);
      expect(answer.content.map((part) => part.type)).toEqual(["thinking", "thinking", "toolCall"]);
      expect(
        JSON.parse((answer.content[0] as { thinkingSignature: string }).thinkingSignature),
      ).toEqual({ [API]: signed });
      expect(replayed).toEqual([
        { type: "reasoning", options: signed },
        { type: "reasoning", options: redacted },
        { type: "tool-call", options: {} },
      ]);
    }),
  );

  test.effect("OpenAI's item ids and encrypted reasoning are handed back", () =>
    Effect.gen(function* () {
      const reasoning = { openai: { itemId: "rs_1", encryptedContent: "enc-1" } };
      const { replayed } = yield* roundTrip([
        { type: "reasoning-start", id: "rs_1:0", metadata: reasoning },
        { type: "reasoning-delta", id: "rs_1:0", delta: "Looking." },
        { type: "reasoning-end", id: "rs_1:0", metadata: reasoning },
        { type: "text-start", id: "msg_1", metadata: { openai: { itemId: "msg_1" } } },
        { type: "text-delta", id: "msg_1", delta: "One moment." },
        {
          type: "text-end",
          id: "msg_1",
          metadata: { openai: { itemId: "msg_1", annotations: [] } },
        },
        ...call({ openai: { itemId: "fc_1" } }),
        finish,
      ]);
      expect(replayed).toEqual([
        { type: "reasoning", options: reasoning },
        { type: "text", options: { openai: { itemId: "msg_1", annotations: [] } } },
        { type: "tool-call", options: { openai: { itemId: "fc_1" } } },
      ]);
    }),
  );

  test.effect("Gemini's thought signatures are handed back", () =>
    Effect.gen(function* () {
      const { replayed } = yield* roundTrip([
        { type: "text-start", id: "0" },
        { type: "text-delta", id: "0", delta: "Checking." },
        { type: "text-end", id: "0", metadata: { google: { thoughtSignature: "ts-text" } } },
        ...call({ google: { thoughtSignature: "ts-call" } }),
        finish,
      ]);
      expect(replayed).toEqual([
        { type: "text", options: { google: { thoughtSignature: "ts-text" } } },
        { type: "tool-call", options: { google: { thoughtSignature: "ts-call" } } },
      ]);
    }),
  );

  test.effect("signatures another provider wrote, or none at all, hand back nothing", () =>
    Effect.gen(function* () {
      const { prompts, round } = yield* providerOver([
        { type: "text-start", id: "0" },
        { type: "text-delta", id: "0", delta: "Done." },
        { type: "text-end", id: "0" },
        { type: "finish", reason: "stop", usage },
      ]);
      const elsewhere: AssistantMessage = {
        role: "assistant",
        // As pi-ai's own Anthropic and OpenAI Responses providers keep them.
        content: [
          { type: "thinking", thinking: "Hm.", thinkingSignature: "EqQBCkgIARABGAI" },
          { type: "thinking", thinking: "", thinkingSignature: "{not json" },
          { type: "text", text: "One moment.", textSignature: '{"v":1,"id":"msg_9"}' },
          { type: "text", text: "Unsigned." },
          {
            type: "toolCall",
            id: "call-1",
            name: "lookup",
            arguments: {},
            thoughtSignature: JSON.stringify({ [API]: "not metadata" }),
          },
        ],
        api: "anthropic-messages",
        provider: "anthropic",
        model: "elsewhere",
        usage: {
          input: 0,
          output: 0,
          cacheRead: 0,
          cacheWrite: 0,
          totalTokens: 0,
          cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
        },
        stopReason: "toolUse",
        timestamp: 0,
      };
      yield* round([asked, elsewhere, answered]);
      expect(replayedOf(prompts[0]!)).toEqual([
        { type: "reasoning", options: {} },
        { type: "reasoning", options: {} },
        { type: "text", options: {} },
        { type: "text", options: {} },
        { type: "tool-call", options: {} },
      ]);
    }),
  );
});

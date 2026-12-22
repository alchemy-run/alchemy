import { API, makeAssistant, makeProvider, promptOf } from "@alchemy.run/pi/internal/provider";
import { inFlight, liveOf, stoppedOf, usageOf } from "@alchemy.run/pi/Live";
import { describe, expect, test } from "@alchemy.run/test";
import type { ConversationView } from "@earendil-works/pi-durable";
import { RuntimeContext } from "alchemy/RuntimeContext";
import { AiError, LanguageModel, Prompt, type Response } from "effect/ai";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";

const tags = ["unit", "provider:pi"];

type ToolResultMessage = Extract<
  Parameters<typeof promptOf>[0][number],
  { readonly role: "toolResult" }
>;

const answerFrom = (...parts: Response.StreamPartEncoded[]) => {
  const { partial, onPart } = makeAssistant({ api: API, provider: "smart", id: "smart" }, () => {});
  for (const part of parts) onPart(part);
  return structuredClone(partial);
};

describe("Pi response metadata and usage", { tags }, () => {
  test.effect("keeps the response id and actual model separate from the requested model", () =>
    Effect.sync(() => {
      const answer = answerFrom(
        { type: "response-metadata", id: "gen-1" },
        { type: "response-metadata", modelId: "vendor/model-2026" },
      );
      expect(answer).toMatchObject({
        model: "smart",
        responseId: "gen-1",
        responseModel: "vendor/model-2026",
      });
    }),
  );

  test.effect(
    "counts cache reads, writes and reasoning once even when uncached includes writes",
    () =>
      Effect.sync(() => {
        const answer = answerFrom({
          type: "finish",
          reason: "stop",
          usage: {
            inputTokens: { total: 100, uncached: 80, cacheRead: 20, cacheWrite: 10 },
            outputTokens: { total: 5, text: 3, reasoning: 2 },
          },
        });
        expect(answer.usage).toMatchObject({
          input: 70,
          cacheRead: 20,
          cacheWrite: 10,
          output: 5,
          reasoning: 2,
          totalTokens: 105,
        });
      }),
  );

  test.effect("includes cached tokens in the total when the model omits its input total", () =>
    Effect.sync(() => {
      const answer = answerFrom({
        type: "finish",
        reason: "stop",
        usage: {
          inputTokens: { uncached: 70, cacheRead: 20, cacheWrite: 10 },
          outputTokens: { total: 5 },
        },
      });
      expect(answer.usage).toMatchObject({ input: 70, totalTokens: 105 });
    }),
  );

  test.effect("uses OpenRouter's billed total only with complete accounting", () =>
    Effect.sync(() => {
      const costOf = (usage: Response.ProviderMetadata) =>
        answerFrom({
          type: "finish",
          reason: "stop",
          usage: { inputTokens: {}, outputTokens: {} },
          metadata: { openrouter: { usage } },
        }).usage.cost;

      expect(costOf({ cost: 0.25, is_byok: false })).toMatchObject({
        total: 0.25,
        totalFromProvider: true,
      });
      expect(
        costOf({
          cost: 0.01,
          is_byok: true,
          cost_details: {
            upstream_inference_prompt_cost: 0.2,
            upstream_inference_completions_cost: 0.3,
          },
        }),
      ).toMatchObject({ total: 0.51, totalFromProvider: true });
      expect(costOf({ cost: 0.01, is_byok: true }).totalFromProvider).toBeUndefined();
      expect(costOf({ cost: null, is_byok: false }).totalFromProvider).toBeUndefined();
    }),
  );
});

const replay = (answer: ReturnType<typeof answerFrom>, provider = "smart") =>
  Prompt.make(promptOf([answer], { provider, input: ["text"] })).content.flatMap((message) =>
    message.role === "assistant"
      ? message.content.map(({ type, options }) => ({ type, options }))
      : [],
  );

describe("Pi transcript replay", { tags }, () => {
  test.effect("keeps signed and redacted thinking separate from unsigned text", () =>
    Effect.sync(() => {
      const signed = { anthropic: { info: { type: "thinking" as const, signature: "sig" } } };
      const redacted = {
        anthropic: { info: { type: "redacted_thinking" as const, redactedData: "opaque" } },
      };
      const answer = answerFrom(
        { type: "reasoning-start", id: "0" },
        { type: "reasoning-delta", id: "0", delta: "Checking." },
        { type: "reasoning-delta", id: "0", delta: "", metadata: signed },
        { type: "reasoning-end", id: "0" },
        { type: "reasoning-start", id: "1", metadata: redacted },
        { type: "reasoning-end", id: "1" },
        { type: "text-start", id: "0" },
        { type: "text-delta", id: "0", delta: "Done." },
        { type: "text-end", id: "0" },
      );
      expect(replay(answer)).toEqual([
        { type: "reasoning", options: signed },
        { type: "reasoning", options: redacted },
        { type: "text", options: {} },
      ]);
    }),
  );

  test.effect("merges item metadata across stream parts only for the originating provider", () =>
    Effect.sync(() => {
      const answer = answerFrom(
        { type: "reasoning-start", id: "rs", metadata: { openai: { itemId: "rs" } } },
        { type: "reasoning-end", id: "rs", metadata: { openai: { encryptedContent: "opaque" } } },
        { type: "text-start", id: "msg", metadata: { openai: { itemId: "msg" } } },
        { type: "text-end", id: "msg", metadata: { openai: { annotations: [] } } },
        {
          type: "tool-params-start",
          id: "call",
          name: "lookup",
          metadata: { openai: { itemId: "fc" } },
        },
        { type: "tool-params-end", id: "call" },
        { type: "tool-call", id: "call", name: "lookup", params: {} },
      );
      const unsigned = ["reasoning", "text", "tool-call"].map((type) => ({ type, options: {} }));
      expect(replay(answer, "fast")).toEqual(unsigned);
      expect(replay({ ...answer, api: "openai-responses" })).toEqual(unsigned);
      expect(replay(answer)).toEqual([
        { type: "reasoning", options: { openai: { itemId: "rs", encryptedContent: "opaque" } } },
        { type: "text", options: { openai: { itemId: "msg", annotations: [] } } },
        { type: "tool-call", options: { openai: { itemId: "fc" } } },
      ]);
    }),
  );

  test.effect("replays Gemini signatures but ignores foreign or malformed signatures", () =>
    Effect.sync(() => {
      const text = { google: { thoughtSignature: "text" } };
      const call = { google: { thoughtSignature: "call" } };
      const answer = answerFrom(
        { type: "text-start", id: "0" },
        { type: "text-end", id: "0", metadata: text },
        { type: "tool-call", id: "0", name: "lookup", params: {}, metadata: call },
      );
      answer.content.push(
        { type: "thinking", thinking: "", thinkingSignature: "{not json" },
        { type: "text", text: "Foreign", textSignature: '{"v":1,"id":"msg_9"}' },
        { type: "text", text: "Invalid", textSignature: JSON.stringify({ [API]: "invalid" }) },
      );
      expect(replay(answer)).toEqual([
        { type: "text", options: text },
        { type: "tool-call", options: call },
        { type: "reasoning", options: {} },
        { type: "text", options: {} },
        { type: "text", options: {} },
      ]);
    }),
  );

  test.effect(
    "sends the images of a round's results after them, to a model that reads images",
    () =>
      Effect.sync(() => {
        const image = { type: "image" as const, mimeType: "image/png", data: "iVBORw0KGgo=" };
        const result = (
          toolCallId: string,
          ...content: ToolResultMessage["content"]
        ): ToolResultMessage => ({
          role: "toolResult",
          toolCallId,
          toolName: "read",
          content,
          isError: false,
          timestamp: 0,
        });
        const messages = [
          result("a", { type: "text", text: "logo.png" }, image),
          result("b", { type: "text", text: "notes" }),
          { role: "user" as const, content: "And now?", timestamp: 0 },
          result("c", image),
        ];
        const sent = (...input: Array<"text" | "image">) =>
          Prompt.make(promptOf(messages, { provider: "smart", input })).content.map((message) =>
            typeof message.content === "string"
              ? message.content
              : message.content.map((part) =>
                  part.type === "tool-result"
                    ? part.result
                    : part.type === "text"
                      ? part.text
                      : part.type,
                ),
          );
        expect(sent("text", "image")).toEqual([
          ["logo.png"],
          ["notes"],
          ["Attached image(s) from tool result:", "file"],
          ["And now?"],
          ["(see attached image)"],
          ["Attached image(s) from tool result:", "file"],
        ]);
        expect(sent("text")).toEqual([
          ["logo.png\n[image image/png]"],
          ["notes"],
          ["And now?"],
          ["[image image/png]"],
        ]);
      }),
  );
});

type Transcript = Parameters<ReturnType<typeof makeProvider>["streamSimple"]>[1];

/** The event Pi's stream ends on when the model answers with `parts`. */
const terminal = (
  parts: Stream.Stream<Response.StreamPartEncoded, AiError.AiError>,
  signal?: AbortSignal,
) =>
  Effect.gen(function* () {
    const model = yield* LanguageModel.make({
      generateText: () => Effect.succeed([]),
      streamText: () => parts,
    });
    const run = Effect.runPromiseExitWith(yield* Effect.context<RuntimeContext>());
    const provider = makeProvider("test", model, (request, signal) => run(request, { signal }));
    const transcript = { messages: [{ role: "user", content: "Hi", timestamp: 0 }] } as Transcript;
    const events = provider.streamSimple(provider.getModels()[0]!, transcript, { signal });
    return Option.getOrUndefined(
      yield* Stream.runLast(Stream.fromAsyncIterable(events, (error) => error)),
    );
  }).pipe(Effect.provide(RuntimeContext.phantom));

const failing = (reason: AiError.AiErrorReason) =>
  Stream.fail(AiError.make({ module: "test", method: "streamText", reason }));

const answerText: Response.StreamPartEncoded[] = [
  { type: "text-start", id: "t" },
  { type: "text-delta", id: "t", delta: "Partial" },
  { type: "text-end", id: "t" },
];
const toolCall: Response.StreamPartEncoded = {
  type: "tool-call",
  id: "c",
  name: "lookup",
  params: {},
};
const finish = (reason: Response.FinishReason): Response.FinishPartEncoded => ({
  type: "finish",
  reason,
  usage: { inputTokens: {}, outputTokens: {} },
});

describe("how a model's stream ends in Pi", { tags }, () => {
  test.effect("an error finish is an error that keeps the partial text", () =>
    Effect.gen(function* () {
      expect(yield* terminal(Stream.fromIterable([...answerText, finish("error")]))).toMatchObject({
        type: "error",
        reason: "error",
        error: {
          stopReason: "error",
          rawStopReason: "error",
          content: [{ type: "text", text: "Partial" }],
          errorMessage: "The model finished with an error. Please retry your request.",
        },
      });
    }),
  );

  test.effect("text or a tool call cannot stand in for a missing finish", () =>
    Effect.gen(function* () {
      for (const parts of [answerText, [toolCall], []]) {
        expect(yield* terminal(Stream.fromIterable(parts))).toMatchObject({
          type: "error",
          reason: "error",
          error: {
            stopReason: "error",
            errorMessage:
              "The model stream ended without a finish part. Please retry your request.",
          },
        });
      }
    }),
  );

  test.effect("a failed request says its kind, status and message, and whether to retry", () =>
    Effect.gen(function* () {
      const http = (status: number) => ({ response: { status, headers: {} } });
      const messageFor = (reason: AiError.AiErrorReason) =>
        Effect.map(terminal(failing(reason)), (event) =>
          event?.type === "error" ? event.error.errorMessage : undefined,
        );
      expect(
        yield* messageFor(
          new AiError.InternalProviderError({ description: "Overworked.", http: http(529) }),
        ),
      ).toBe(
        "InternalProviderError (HTTP 529): Internal provider error: Overworked. Please retry your request.",
      );
      expect(yield* messageFor(new AiError.RateLimitError({}))).toBe(
        "RateLimitError: Rate limit exceeded. Please retry your request.",
      );
      expect(
        yield* messageFor(new AiError.AuthenticationError({ kind: "InvalidKey", http: http(401) })),
      ).toBe("AuthenticationError (HTTP 401): InvalidKey: Verify your API key is correct");
    }),
  );

  test.effect("an aborted request stays aborted", () =>
    Effect.gen(function* () {
      expect(yield* terminal(Stream.never, AbortSignal.abort())).toMatchObject({
        type: "error",
        reason: "aborted",
        error: { stopReason: "aborted" },
      });
    }),
  );

  test.effect("a finished tool call and a refusal complete normally", () =>
    Effect.gen(function* () {
      expect(yield* terminal(Stream.fromIterable([toolCall, finish("tool-calls")]))).toMatchObject({
        type: "done",
        reason: "toolUse",
        message: { stopReason: "toolUse" },
      });
      expect(yield* terminal(Stream.succeed(finish("content-filter")))).toMatchObject({
        type: "done",
        reason: "stop",
        message: { stopReason: "stop", rawStopReason: "content-filter" },
      });
    }),
  );
});

/** A conversation as Pi publishes it, with `live` as its `pi.live` document. */
const view = (live: unknown, entries: ReadonlyArray<unknown> = []) =>
  ({ docs: { "pi.live": live }, entries }) as unknown as ConversationView;

/** The entry of the answer that made the call `id`. */
const asked = (id: string, input: unknown) => ({
  id: 3,
  model: [
    {
      role: "assistant",
      content: [{ type: "toolCall", id, name: "wait", arguments: input }],
    },
  ],
});

/** An entry of one answer by the model `full`, with what the model counted. */
const answered = (message: object, tokens = 0) => ({
  id: 2,
  model: [
    {
      role: "assistant",
      model: "full",
      content: [],
      usage: { input: tokens, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: tokens },
      ...message,
    },
  ],
});

describe("what a Pi conversation has in flight", { tags }, () => {
  test.effect("a conversation that has run nothing has nothing in flight", () =>
    Effect.sync(() => {
      expect(liveOf(view(undefined))).toEqual({ text: "", tools: [] });
      expect(inFlight(liveOf(view({})))).toBe(false);
    }),
  );

  test.effect("the answer so far and its reasoning are read from the partial message", () =>
    Effect.sync(() => {
      const live = liveOf(
        view({
          generation: {
            attempt: 1,
            message: {
              content: [
                { type: "thinking", thinking: "Hm." },
                { type: "text", text: "Looking" },
                { type: "toolCall", id: "call-1", name: "wait", arguments: { millis: 5 } },
              ],
            },
          },
        }),
      );
      expect(live).toEqual({
        text: "Looking",
        reasoning: "Hm.",
        // A call the model is still writing has not started.
        tools: [{ callId: "call-1", name: "wait", status: "pending", input: { millis: 5 } }],
      });
    }),
  );

  test.effect(
    "a running call keeps what it was called with, and a stored one is not in flight",
    () =>
      Effect.sync(() => {
        const live = liveOf(
          view(
            {
              tools: [
                { callId: "call-1", name: "wait", status: "running", output: "half" },
                { callId: "call-2", name: "wait", status: "done", entry: 5 },
              ],
            },
            [asked("call-1", { millis: 1500 })],
          ),
        );
        expect(live.tools).toEqual([
          {
            callId: "call-1",
            name: "wait",
            status: "in_progress",
            input: { millis: 1500 },
            output: "half",
          },
        ]);
      }),
  );

  test.effect("a call Pi parks, under whichever name, is in progress", () =>
    Effect.sync(() => {
      const live = liveOf(
        view({
          tools: [
            { callId: "a", name: "approve", status: "sleeping" },
            { callId: "b", name: "delegate", status: "waiting" },
            { callId: "c", name: "wait", status: "pending" },
          ],
        }),
      );
      expect(live.tools.map((tool) => tool.status)).toEqual([
        "in_progress",
        "in_progress",
        "pending",
      ]);
    }),
  );

  test.effect("a call a tool made stays in flight once it is done, with how it ended", () =>
    Effect.sync(() => {
      const live = liveOf(
        view({
          tools: [{ callId: "call-1", name: "codemode", status: "running" }],
          nestedTools: [
            {
              callId: "call-1/a",
              name: "add",
              status: "done",
              parentCallId: "call-1",
              arguments: { a: 1, b: 2 },
              summary: { isError: true },
            },
            {
              callId: "call-1/b",
              name: "add",
              status: "done",
              parentCallId: "call-1",
              arguments: { a: 5, b: 6 },
              summary: { isError: false },
            },
            {
              callId: "call-1/c",
              name: "add",
              status: "running",
              parentCallId: "call-1",
              arguments: { a: 3, b: 4 },
            },
          ],
        }),
      );
      expect(live.tools.slice(1)).toEqual([
        {
          callId: "call-1/a",
          name: "add",
          status: "failed",
          input: { a: 1, b: 2 },
          parent: "call-1",
        },
        {
          callId: "call-1/b",
          name: "add",
          status: "completed",
          input: { a: 5, b: 6 },
          parent: "call-1",
        },
        {
          callId: "call-1/c",
          name: "add",
          status: "in_progress",
          input: { a: 3, b: 4 },
          parent: "call-1",
        },
      ]);
    }),
  );

  test.effect("a request that is tried again is a notice that says why", () =>
    Effect.sync(() => {
      const live = liveOf(view({ generation: { attempt: 2, retry: { at: 1700, error: "busy" } } }));
      expect(live).toEqual({
        text: "",
        tools: [],
        notice: { title: "Trying again", severity: "warning", description: "busy" },
      });
      expect(inFlight(live)).toBe(true);
    }),
  );

  test.effect("only a compaction the answer waits for is reported", () =>
    Effect.sync(() => {
      const compaction = (blocking: boolean) => ({
        compactions: [{ taskId: 1, trigger: "threshold", blocking, attempt: 1 }],
      });
      expect(liveOf(view(compaction(true)))).toEqual({
        text: "",
        tools: [],
        compaction: { status: "in_progress" },
      });
      expect(liveOf(view(compaction(false)))).toEqual({ text: "", tools: [] });
      // One that failed is reported while its run is still on, not after.
      const failed = { compactionFailure: { taskId: 1, trigger: "overflow", error: "Too long" } };
      expect(liveOf(view({ ...failed, run: { taskId: 2 } }))).toEqual({
        text: "",
        tools: [],
        compaction: { status: "failed", error: "Too long" },
      });
      expect(liveOf(view(failed))).toEqual({ text: "", tools: [] });
    }),
  );

  test.effect("an idle conversation says how its newest run ended", () =>
    Effect.sync(() => {
      const entry = { id: 1, model: [] };
      const failed = (reason: string, detail?: string) =>
        stoppedOf(view({ runFailure: { taskId: 1, inputs: [], reason, detail } }, [entry]));
      expect(failed("model_error", "overloaded")).toEqual({
        stopReason: "error",
        error: "overloaded",
      });
      expect(failed("faulted")).toEqual({ stopReason: "error" });
      expect(failed("aborted")).toEqual({ stopReason: "cancelled" });
      expect(failed("turn_limit", "3 turns")).toEqual({ stopReason: "max_turn_requests" });
      // A run Pi ended to start over, or with nothing to answer, did not fail.
      expect(failed("reset")).toEqual({ stopReason: "end_turn" });
      expect(failed("nothing_to_answer")).toEqual({ stopReason: "end_turn" });
      // A run that answered.
      expect(stoppedOf(view({}, [entry]))).toEqual({ stopReason: "end_turn" });
      // How its model ended the answer, where it says more than that it did.
      expect(stoppedOf(view({}, [answered({ stopReason: "length" })]))).toEqual({
        stopReason: "max_tokens",
      });
      expect(
        stoppedOf(view({}, [answered({ stopReason: "stop", rawStopReason: "content-filter" })])),
      ).toEqual({ stopReason: "refusal" });
      // Nothing in its transcript: it has had no turn.
      expect(stoppedOf(view({}))).toBeUndefined();
    }),
  );

  test.effect("how full the context is comes from the newest answer and its model's window", () =>
    Effect.sync(() => {
      const sizeOf = (model: string) => (model === "full" ? 128_000 : undefined);
      expect(usageOf(view({}, [answered({}, 120_000)]), sizeOf)).toEqual({
        used: 120_000,
        size: 128_000,
      });
      // No answer yet, an answer that counted nothing, a model the harness does not list.
      expect(usageOf(view({}), sizeOf)).toBeUndefined();
      expect(usageOf(view({}, [answered({})]), sizeOf)).toBeUndefined();
      expect(usageOf(view({}, [answered({ model: "other" }, 5)]), sizeOf)).toBeUndefined();
    }),
  );
});

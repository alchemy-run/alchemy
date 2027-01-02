import { CurrentRoundSettings } from "@alchemy.run/ai/RoundSettings";
import type { SessionEvent } from "@alchemy.run/ai/Session";
import { chatResponse, complete, promptOf } from "@alchemy.run/opencode/internal/chat";
import {
  inFlight,
  logReader,
  throttled,
  type Flight,
  type LogEvent,
} from "@alchemy.run/opencode/Live";
import { describe, expect, test } from "@alchemy.run/test";
import { LanguageModel, Prompt, type Response, Tool } from "effect/ai";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";

const tags = ["unit", "provider:opencode"];

const event = (type: string, data: LogEvent["data"] = {}, seq?: number): LogEvent => ({
  type,
  data,
  ...(seq === undefined ? {} : { durable: { seq } }),
});

/** What the log leaves in flight after `events`. */
const after = (...events: ReadonlyArray<LogEvent>) => {
  const flight = inFlight();
  return events.map(flight).at(-1)!;
};

describe("what an OpenCode session's log has in flight", { tags }, () => {
  test.effect("text and reasoning grow with their deltas, and end with their part", () =>
    Effect.sync(() => {
      expect(
        after(
          event("session.reasoning.started"),
          event("session.reasoning.delta", { delta: "Hm." }),
          event("session.text.started"),
          event("session.text.delta", { delta: "Look" }),
          event("session.text.delta", { delta: "ing" }),
        ).live,
      ).toEqual({ text: "Looking", reasoning: "Hm.", tools: [] });
      expect(
        after(
          event("session.text.started"),
          event("session.text.delta", { delta: "Looking" }),
          event("session.text.ended"),
        ).live,
      ).toEqual({ text: "", tools: [] });
    }),
  );

  test.effect("a tool is pending, then in progress with its input, then gone with its result", () =>
    Effect.sync(() => {
      const started = event("session.tool.input.started", { id: "call-1", name: "add" });
      const called = event("session.tool.called", { id: "call-1", input: { a: 1 } });
      expect(after(started).live.tools).toEqual([
        { callId: "call-1", name: "add", status: "pending" },
      ]);
      expect(after(started, called).live.tools).toEqual([
        { callId: "call-1", name: "add", status: "in_progress", input: { a: 1 } },
      ]);
      expect(
        after(started, called, event("session.tool.success", { id: "call-1" })).live.tools,
      ).toEqual([]);
    }),
  );

  test.effect("a scheduled retry and a compaction are reported until the turn moves on", () =>
    Effect.sync(() => {
      const retry = event("session.retry.scheduled", { at: 1700, error: { message: "busy" } });
      expect(after(retry).live).toEqual({
        text: "",
        tools: [],
        notice: { title: "Trying again", severity: "warning", description: "busy" },
      });
      expect(after(retry, event("session.text.started")).live).toEqual({ text: "", tools: [] });
      const compacting = event("session.compaction.started", { reason: "auto" });
      expect(after(compacting).live).toEqual({
        text: "",
        tools: [],
        compaction: { status: "in_progress" },
      });
      expect(
        after(compacting, event("session.compaction.failed", { error: { message: "Too long" } }))
          .live,
      ).toEqual({ text: "", tools: [], compaction: { status: "failed", error: "Too long" } });
      expect(after(compacting, event("session.compaction.ended")).live).toEqual({
        text: "",
        tools: [],
      });
    }),
  );

  test.effect("a turn says how it ended, until the next one starts", () =>
    Effect.sync(() => {
      const failed = event("session.execution.failed", { error: { message: "No credit" } });
      expect(after(event("session.tool.called", { id: "call-1" }), failed)).toEqual({
        live: { text: "", tools: [] },
        stopped: { stopReason: "error", error: "No credit" },
      });
      expect(after(event("session.execution.interrupted")).stopped).toEqual({
        stopReason: "cancelled",
      });
      expect(after(event("session.execution.succeeded")).stopped).toEqual({
        stopReason: "end_turn",
      });
      expect(after(failed, event("session.execution.started")).stopped).toBeUndefined();
    }),
  );

  test.effect("a part whose start was not read is not reported: half of it would be wrong", () =>
    Effect.sync(() => {
      expect(after(event("session.text.delta", { delta: "ing" })).live).toEqual({
        text: "",
        tools: [],
      });
      expect(
        after(
          event("session.text.delta", { delta: "ing" }),
          event("session.text.ended"),
          event("session.text.started"),
          event("session.text.delta", { delta: "Next" }),
        ).live,
      ).toEqual({ text: "Next", tools: [] });
    }),
  );

  test.effect("a turn that succeeds ends as its model ended the last step", () =>
    Effect.sync(() => {
      const ended = (finish: string) =>
        after(event("session.step.ended", { finish }), event("session.execution.succeeded"))
          .stopped;
      expect(ended("stop")).toEqual({ stopReason: "end_turn" });
      expect(ended("length")).toEqual({ stopReason: "max_tokens" });
      expect(ended("content-filter")).toEqual({ stopReason: "refusal" });
      // OpenCode has a cut-off model go on twice, then gives up with an error of its own.
      expect(
        after(
          event("session.step.ended", { finish: "length" }),
          event("session.execution.failed", {
            error: { type: "output-limit", message: "Response still truncated" },
          }),
        ).stopped,
      ).toEqual({ stopReason: "max_tokens" });
    }),
  );

  test.effect("how full the context is comes from the newest step and its model's window", () =>
    Effect.sync(() => {
      const flight = inFlight((model) => (model === "fast" ? 128_000 : undefined));
      const step = (model: string, input: number) => [
        event("session.step.started", { model: { id: model, providerID: "x" } }),
        event("session.step.ended", {
          finish: "stop",
          tokens: { input, output: 10, reasoning: 0, cache: { read: 5, write: 0 } },
        }),
      ];
      expect(step("fast", 100).map(flight).at(-1)!.usage).toEqual({ used: 115, size: 128_000 });
      // A model the harness does not list: what was known stays.
      expect(step("other", 900).map(flight).at(-1)!.usage).toEqual({ used: 115, size: 128_000 });
    }),
  );
});

describe("a followed OpenCode log as a session's events", { tags }, () => {
  /** Reads `events` with OpenCode answering `status` each time it is asked. */
  const read = (
    events: ReadonlyArray<LogEvent & { readonly bus?: true }>,
    status: "idle" | "working",
    options: { readonly after?: number; readonly standing?: Flight } = {},
  ) =>
    Effect.gen(function* () {
      const reader = logReader({
        after: options.after ?? 0,
        ...(options.standing === undefined ? {} : { standing: options.standing }),
        status: Effect.succeed({ type: "status" as const, status, queued: [] }),
        // Every stored event is an item here, and may have changed the status.
        fold: (event) =>
          event.durable === undefined
            ? undefined
            : {
                status: true,
                entry: { seq: event.durable.seq, item: { type: "user", text: event.type } },
              },
      });
      const out: Array<SessionEvent> = [...(yield* reader.first)];
      for (const each of events) {
        // What the model writes comes from OpenCode's bus, the rest from the session's log.
        out.push(...(each.bus === true ? reader.written(each) : yield* reader.on(each)));
      }
      return out;
    });

  test.effect("a reader that joins while a tool runs is told so once the stored log is read", () =>
    Effect.gen(function* () {
      const events = yield* read(
        [
          event("session.tool.input.started", { id: "call-1", name: "add" }),
          event("session.tool.called", { id: "call-1", input: { a: 1 } }),
          event("log.synced"),
        ],
        "working",
      );
      expect(events).toEqual([
        { type: "status", status: "working", queued: [] },
        {
          type: "live",
          text: "",
          tools: [{ callId: "call-1", name: "add", status: "in_progress", input: { a: 1 } }],
        },
      ]);
    }),
  );

  test.effect("a reader that joins an idle session is told nothing is in flight", () =>
    Effect.gen(function* () {
      const events = yield* read([event("stored", {}, 1), event("log.synced")], "idle", {
        after: 1,
      });
      expect(events).toEqual([
        { type: "status", status: "idle", queued: [] },
        { type: "live", text: "", tools: [] },
      ]);
    }),
  );

  test.effect("a reader that joins after a turn failed is told why", () =>
    Effect.gen(function* () {
      const events = yield* read(
        [
          event("session.execution.failed", { error: { message: "No credit" } }),
          event("log.synced"),
        ],
        "idle",
      );
      expect(events).toEqual([
        { type: "status", status: "idle", queued: [] },
        {
          type: "status",
          status: "idle",
          queued: [],
          stopReason: "error",
          error: "No credit",
        },
        { type: "live", text: "", tools: [] },
      ]);
    }),
  );

  test.effect("a reader given what the stored log left is told why with its first status", () =>
    Effect.gen(function* () {
      const failed = event("session.execution.failed", { error: { message: "No credit" } });
      const events = yield* read([failed, event("log.synced")], "idle", {
        standing: inFlight()(failed),
      });
      expect(events).toEqual([
        {
          type: "status",
          status: "idle",
          queued: [],
          stopReason: "error",
          error: "No credit",
        },
        { type: "live", text: "", tools: [] },
      ]);
    }),
  );

  test.effect(
    "stored items after the reader's cursor are sent, and what is live follows them",
    () =>
      Effect.gen(function* () {
        const events = yield* read(
          [
            event("old", {}, 1),
            event("new", {}, 2),
            event("log.synced"),
            // The log has a part's start too: it is taken from the bus, where its pieces are.
            event("session.text.started"),
            { ...event("session.text.started"), bus: true },
            { ...event("session.text.delta", { delta: "Hi" }), bus: true },
          ],
          "working",
          { after: 1 },
        );
        expect(events).toEqual([
          { type: "status", status: "working", queued: [] },
          { type: "item", seq: 2, item: { type: "user", text: "new" } },
          { type: "live", text: "", tools: [] },
          { type: "live", text: "Hi", tools: [] },
        ]);
      }),
  );
});

describe("how often an OpenCode reader is sent what is written", { tags }, () => {
  const live = (text: string, tools: ReadonlyArray<string> = []): SessionEvent => ({
    type: "live",
    text,
    tools: tools.map((callId) => ({ callId, name: "add", status: "in_progress" as const })),
  });
  const sent = (events: ReadonlyArray<SessionEvent>) =>
    throttled(Stream.fromIterable(events)).pipe(
      Stream.runCollect,
      Effect.map((sent) => Array.from(sent)),
    );

  test.effect("of the snapshots of one moment that differ only in text, the last is sent", () =>
    Effect.gen(function* () {
      expect(yield* sent([live("a"), live("ab"), live("abc")])).toEqual([live("abc")]);
    }),
  );

  test.effect("a tool that started and ended within one moment is still sent", () =>
    Effect.gen(function* () {
      expect(
        yield* sent([live("a"), live("a", ["call-1"]), live("ab", ["call-1"]), live("ab")]),
      ).toEqual([live("a", ["call-1"]), live("ab")]);
    }),
  );

  test.effect("items and statuses pass through, in their order", () =>
    Effect.gen(function* () {
      const item: SessionEvent = { type: "item", seq: 1, item: { type: "user", text: "hi" } };
      const idle: SessionEvent = { type: "status", status: "idle", queued: [] };
      expect(yield* sent([live("a"), item, live(""), idle])).toEqual([item, live(""), idle]);
    }),
  );
});

describe("what OpenCode asks to be cached", { tags }, () => {
  const cache_control = { type: "ephemeral" as const, ttl: "1h" };
  const marked = {
    anthropic: { cacheControl: cache_control },
    bedrock: { cachePoint: { type: "default", ttl: "1h" } },
  };

  test.effect("keeps its place and its lifetime, on text, tool results and the system prompt", () =>
    Effect.sync(() => {
      const prompt = Prompt.make(
        promptOf([
          {
            role: "system",
            content: [
              { type: "text", text: "Be brief.", cache_control },
              { type: "text", text: "Be kind.", cache_control },
            ],
          },
          {
            role: "user",
            content: [
              { type: "text", text: "First." },
              { type: "text", text: "Second.", cache_control },
            ],
          },
          {
            role: "assistant",
            content: null,
            tool_calls: [{ id: "1", function: { name: "add", arguments: "{}" } }],
          },
          {
            role: "tool",
            tool_call_id: "1",
            content: [{ type: "text", text: "3", cache_control }],
          },
        ]),
      ).content;
      // One system message, joined as OpenCode joins it when it marks nothing.
      expect(prompt[0]).toMatchObject({ content: "Be brief.\nBe kind.", options: marked });
      expect(
        prompt
          .slice(1)
          .flatMap((message) =>
            typeof message.content === "string" ? [] : message.content.map((part) => part.options),
          ),
      ).toEqual([{}, marked, {}, marked]);
    }),
  );

  test.effect("is reported back to it as read and written", () =>
    Effect.promise(async () => {
      const response = chatResponse(
        { model: "smart", messages: [] },
        {
          content: "ok",
          toolCalls: [],
          finishReason: "stop",
          usage: { input: 100, output: 1, cacheRead: 80, cacheWrite: 15 },
        },
      );
      expect(((await response.json()) as { usage: unknown }).usage).toEqual({
        prompt_tokens: 100,
        completion_tokens: 1,
        total_tokens: 101,
        prompt_tokens_details: { cached_tokens: 80, cache_write_tokens: 15 },
      });
    }),
  );
});

describe("how OpenCode asks to be answered", { tags }, () => {
  test.effect("reaches the model, with its tools as OpenCode's own providers send them", () =>
    Effect.gen(function* () {
      const seen: Array<unknown> = [];
      const usage = { inputTokens: { total: 1 }, outputTokens: { total: 1 } };
      const model = yield* LanguageModel.make({
        generateText: () => Effect.succeed([]),
        streamText: ({ toolChoice, tools }) =>
          Stream.unwrap(
            Effect.map(CurrentRoundSettings, (settings) => {
              seen.push({ ...settings, toolChoice, strict: tools.map(Tool.getStrictMode) });
              return Stream.make<[Response.StreamPartEncoded]>({
                type: "finish",
                reason: "stop",
                usage: usage as Response.FinishPartEncoded["usage"],
              });
            }),
          ),
      });
      yield* complete(model, {
        model: "smart",
        messages: [{ role: "user", content: "Add." }],
        tools: [{ function: { name: "add" } }],
        tool_choice: { type: "function", function: { name: "add" } },
        max_completion_tokens: 2000,
        temperature: 0.2,
        top_p: 0.9,
        reasoning_effort: "high",
      });
      expect(seen).toEqual([
        {
          maxTokens: 2000,
          temperature: 0.2,
          topP: 0.9,
          reasoning: "high",
          toolChoice: { tool: "add" },
          strict: [false],
        },
      ]);
    }),
  );

  test.effect("a conversation it ends in the assistant's name ends in the user's", () =>
    Effect.sync(() => {
      const messages = Prompt.make(
        promptOf([
          { role: "user", content: "Add." },
          { role: "assistant", content: "Maximum steps reached." },
        ]),
      ).content;
      expect(messages.map(({ role }) => role)).toEqual(["user", "user"]);
    }),
  );
});

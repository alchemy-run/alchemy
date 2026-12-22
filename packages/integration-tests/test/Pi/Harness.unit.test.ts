import * as AI from "@alchemy.run/ai";
import * as Pi from "@alchemy.run/pi";
import { describe, expect, it } from "@alchemy.run/test";
import { RuntimeContext } from "alchemy/RuntimeContext";
import { PlatformServices } from "alchemy/Util/PlatformServices";
import { LanguageModel, type Response } from "effect/ai";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

class Writer extends AI.Model<Writer>()("writer") {}

class Phase extends AI.ThreadState("phase", {
  schema: Schema.Literals(["draft", "review", "approved"]),
  initial: "draft",
}) {}

const Review = AI.Tool(
  "review",
  {
    description: "Submit the draft for review.",
    parameters: Schema.Struct({}),
    success: Schema.String,
  },
  Effect.fn(function* () {
    yield* Phase.set("review");
    return "Reviewed";
  }),
);

class Editor extends Pi.Extension<Editor>()(
  "editor",
  {},
  Effect.succeed({
    hooks: {
      onYield: Effect.fn(function* () {
        if ((yield* Phase) !== "review") return undefined;
        yield* Phase.set("approved");
        return { continue: "Publish the approved draft." };
      }),
    },
  }),
) {}

/** A model that answers from code. `answer` sees each request as a hook or middleware would. */
const answering = (
  answer: (prompt: string) => Effect.Effect<Response.StreamPartEncoded[]>,
): Layer.Layer<Writer> =>
  Writer.layer(
    Layer.effect(
      LanguageModel.LanguageModel,
      LanguageModel.make({
        generateText: () => Effect.succeed([]),
        streamText: ({ prompt }) =>
          Stream.unwrap(Effect.map(answer(JSON.stringify(prompt.content)), Stream.fromIterable)),
      }),
    ),
  );

const says = (text: string, inputTokens = 1): Response.StreamPartEncoded[] => [
  { type: "text-start", id: "t" },
  { type: "text-delta", id: "t", delta: text },
  { type: "text-end", id: "t" },
  {
    type: "finish",
    reason: "stop",
    usage: { inputTokens: { total: inputTokens }, outputTokens: { total: 1 } },
  },
];

const calls = (name: string): Response.StreamPartEncoded[] => [
  { type: "tool-call", id: name, name, params: {}, providerExecuted: false },
  {
    type: "finish",
    reason: "tool-calls",
    usage: { inputTokens: { total: 1 }, outputTokens: { total: 1 } },
  },
];

const ask = Effect.fn(function* (conversation: Pi.Conversation, content: string) {
  const submission = yield* conversation.submit({ type: "input", content, requestId: content });
  return yield* submission.wait;
});

describe("Pi harness", { tags: ["unit", "provider:pi"] }, () => {
  it.effect("continues once from a tool's state and keeps the answer across a restart", () =>
    Effect.gen(function* () {
      const dir = yield* (yield* FileSystem.FileSystem).makeTempDirectoryScoped();
      const file = (yield* Path.Path).join(dir, "writer.sqlite");
      let rounds = 0;
      const model = Writer.layer(
        Layer.effect(
          LanguageModel.LanguageModel,
          LanguageModel.make({
            generateText: () => Effect.succeed([]),
            streamText: () => {
              const round = ++rounds;
              return Stream.fromIterable(
                round === 1 ? calls("review") : says(round === 2 ? "Draft" : "Published"),
              );
            },
          }),
        ),
      );
      const open = Pi.Harness({ models: [Writer], tools: [Review], extensions: [Editor] }).pipe(
        Effect.provide(Layer.mergeAll(model, Pi.SqliteFileStorage(file))),
      );
      const harness = yield* open;
      const conversation = yield* harness.createConversation({ name: "article" });
      const input = { type: "input", content: "Write.", requestId: "first" } as const;
      const submission = yield* conversation.submit(input);
      expect((yield* submission.wait).status).toBe("done");
      yield* conversation.waitForIdle;

      const restarted = yield* open;
      const article = yield* restarted.conversationByName("article");
      expect((yield* article.submit(input)).id).toBe(submission.id);
      expect(yield* article.state(Phase)).toBe("approved");
      const other = yield* restarted.createConversation({ name: "other" });
      expect(yield* other.state(Phase)).toBe("draft");
      const { messages } = yield* article.context;
      expect(messages.filter((message) => message.role !== "system")).toMatchObject([
        { role: "user" },
        { role: "assistant" },
        { role: "toolResult", toolName: "review", isError: false },
        { role: "assistant", content: [{ text: "Draft" }] },
        { role: "user", content: "Publish the approved draft." },
        { role: "assistant", content: [{ text: "Published" }] },
      ]);
      expect(rounds).toBe(3);
    }).pipe(Effect.scoped, Effect.provide([RuntimeContext.phantom, PlatformServices])),
  );

  it.effect("says which conversation a hook, a section, a tool and a model request run for", () =>
    Effect.gen(function* () {
      const seen: Array<string> = [];
      const see = (what: string) =>
        Effect.map(Pi.CurrentConversation, (conversation) => {
          seen.push(`${what} ${conversation?.name ?? `#${conversation?.id}`}`);
          return undefined;
        });
      const Look = AI.Tool(
        "look",
        { description: "Look.", parameters: Schema.Struct({}), success: Schema.Void },
        () => see("tool"),
      );
      class Watcher extends Pi.Extension<Watcher>()(
        "watcher",
        {},
        Effect.succeed({
          sections: { where: () => see("section") },
          hooks: { beforeTool: () => see("hook") },
        }),
      ) {}
      const model = answering((prompt) =>
        Effect.as(see("model"), prompt.includes("tool-result") ? says("Done.") : calls("look")),
      );
      const harness = yield* Pi.Harness({
        models: [Writer],
        tools: [Look],
        extensions: [Watcher],
      }).pipe(Effect.provide(Layer.mergeAll(model, Pi.MemoryStorage)));

      const round = (name: string) =>
        ["section", "model", "hook", "tool", "section", "model"].map((what) => `${what} ${name}`);
      const article = yield* harness.createConversation({ name: "article" });
      yield* ask(article, "Look.");
      expect(seen.splice(0)).toEqual(round("article"));
      const [entry] = yield* article.entries({ limit: 1 });
      yield* ask(yield* article.fork(entry!.id, { name: "fork" }), "Look again.");
      expect(seen.splice(0).every((line) => line.endsWith(" fork"))).toBe(true);
      const root = yield* harness.root();
      yield* ask(root, "Look.");
      expect(seen.splice(0)).toEqual(round(`#${root.id}`));

      // A name given again after a delete is the new conversation's.
      yield* harness.deleteConversation("fork");
      yield* ask(yield* harness.createConversation({ name: "fork" }), "Look.");
      expect(seen.splice(0)).toEqual(round("fork"));
    }).pipe(Effect.provide(RuntimeContext.phantom)),
  );

  it.effect("asks the model to think as hard as the conversation says", () =>
    Effect.gen(function* () {
      const levels: Array<string | undefined> = [];
      const model = answering(() =>
        Effect.map(AI.ThinkingLevel, (level) => {
          levels.push(level);
          return says("Done.");
        }),
      );
      const harness = yield* Pi.Harness({ models: [Writer] }).pipe(
        Effect.provide(Layer.mergeAll(model, Pi.MemoryStorage)),
      );
      const conversation = yield* harness.createConversation({ thinkingLevel: "high" });
      yield* ask(conversation, "One");
      yield* conversation.configure({ thinkingLevel: "max" });
      yield* ask(conversation, "Two");
      yield* conversation.configure({ thinkingLevel: null });
      yield* ask(conversation, "Three");
      expect(levels).toEqual(["high", "max", undefined]);
    }).pipe(Effect.provide(RuntimeContext.phantom)),
  );

  it.effect("gives a model one session id per conversation, and Pi's own messages", () =>
    Effect.gen(function* () {
      const seen: Array<Pi.ModelRequestInfo> = [];
      const model = answering(() =>
        Effect.map(Pi.ModelRequest, (request) => {
          seen.push(request!);
          return says("Noted.");
        }),
      );
      const harness = yield* Pi.Harness({ models: [Writer] }).pipe(
        Effect.provide(Layer.mergeAll(model, Pi.MemoryStorage)),
      );
      const one = yield* harness.createConversation({ name: "one" });
      yield* ask(one, "First");
      yield* ask(one, "Second");
      yield* ask(yield* harness.createConversation({ name: "two" }), "First");
      const [first, second, other] = seen.map(({ sessionId }) => sessionId);
      expect(first).toBeDefined();
      expect(second).toBe(first);
      expect(other).not.toBe(first);
      expect(seen[1]!.messages.filter(({ role }) => role !== "system")).toMatchObject([
        { role: "user" },
        { role: "assistant", content: [{ type: "text", text: "Noted." }] },
        { role: "user" },
      ]);
    }).pipe(Effect.provide(RuntimeContext.phantom)),
  );

  it.effect("compacts each conversation by its own settings", () =>
    Effect.gen(function* () {
      const summarized: Array<string | undefined> = [];
      // Every answer says the request took 1,000 of the model's 128,000 tokens.
      const model = answering((prompt) =>
        Effect.map(Pi.CurrentConversation, (conversation) => {
          if (!prompt.includes("context summarization assistant")) return says("Noted.", 1_000);
          summarized.push(conversation?.name);
          return says("Notes so far.", 1_000);
        }),
      );
      const harness = yield* Pi.Harness({ models: [Writer] }).pipe(
        Effect.provide(Layer.mergeAll(model, Pi.MemoryStorage)),
      );
      const small = { reserveTokens: 127_500, keepRecentTokens: 1, backgroundTokens: 0 };
      const long = yield* harness.createConversation({ name: "long" });
      const short = yield* harness.createConversation({ name: "short", compaction: small });
      for (const text of ["One", "Two", "Three"]) {
        yield* ask(long, text);
        yield* ask(short, text);
      }
      expect(summarized.length).toBeGreaterThan(0);
      expect(new Set(summarized)).toEqual(new Set(["short"]));

      const count = summarized.length;
      yield* short.configure({ compaction: null });
      yield* ask(short, "Four");
      yield* ask(short, "Five");
      expect(summarized.length).toBe(count);
    }).pipe(Effect.provide(RuntimeContext.phantom)),
  );
});

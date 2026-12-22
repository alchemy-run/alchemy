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

  it.effect("ends a run a hook stops before its request, with what is queued behind it", () =>
    Effect.gen(function* () {
      let requests = 0;
      let stopping = true;
      const ends: Array<unknown> = [];
      class Budget extends Pi.Extension<Budget>()(
        "budget",
        {},
        Effect.succeed({
          hooks: {
            beforeRequest: () => Effect.sync(() => (stopping ? Pi.stop("over budget") : undefined)),
            onRunEnd: (end) => Effect.sync(() => void ends.push(end)),
          },
        }),
      ) {}
      const model = answering(() => Effect.sync(() => (requests++, says("Done."))));
      const harness = yield* Pi.Harness({ models: [Writer], extensions: [Budget] }).pipe(
        Effect.provide(Layer.mergeAll(model, Pi.MemoryStorage)),
      );
      const conversation = yield* harness.root();
      const first = yield* conversation.submit({ type: "input", content: "One" });
      const queued = yield* conversation.submit({
        type: "input",
        content: "Two",
        whenBusy: "followUp",
      });
      const aborted = { status: "unanswered", reason: "aborted" };
      expect(yield* first.wait).toMatchObject(aborted);
      expect(yield* queued.wait).toMatchObject(aborted);
      yield* conversation.waitForIdle;
      expect(requests).toBe(0);

      stopping = false;
      expect((yield* ask(conversation, "Three")).status).toBe("done");
      yield* conversation.waitForIdle;
      expect(requests).toBe(1);
      expect(ends).toMatchObject([{ kind: "unanswered", reason: "aborted" }, { kind: "answered" }]);
    }).pipe(Effect.provide(RuntimeContext.phantom)),
  );

  it.effect("never sends the request of a run it could not abort", () =>
    Effect.gen(function* () {
      let requests = 0;
      let refusals = 0;
      const reports: Array<Pi.Report> = [];
      let failing = true;
      class Budget extends Pi.Extension<Budget>()(
        "budget",
        {},
        Effect.succeed({
          hooks: {
            beforeRequest: () =>
              // A reason Pi would try again, were it the model's error.
              Effect.sync(() => (failing ? (refusals++, Pi.stop("rate limit, 429")) : undefined)),
          },
        }),
      ) {}
      const model = answering(() => Effect.sync(() => (requests++, says("Done."))));
      const harness = yield* Pi.Harness({
        models: [Writer],
        extensions: [Budget],
        onReport: (report) => Effect.sync(() => void reports.push(report)),
      }).pipe(Effect.provide(Layer.mergeAll(model, Pi.MemoryStorage)));
      const conversation = yield* harness.root();
      // Everything else is Pi's own: only the abort of the run fails.
      const raw = yield* harness.raw;
      const find = raw.conversation.bind(raw);
      raw.conversation = async (id, context) => {
        const found = await find(id, context);
        if (found !== undefined) {
          found.abort = () => Promise.reject(new Error("storage unavailable"));
        }
        return found;
      };

      expect(yield* ask(conversation, "One")).toMatchObject({
        status: "unanswered",
        reason: "model_error",
      });
      yield* conversation.waitForIdle;
      expect(requests).toBe(0);
      expect(refusals).toBe(1);
      expect(reports.map(({ error }) => String(error)).join()).toContain("storage unavailable");

      // The refusal was that request's alone.
      failing = false;
      expect((yield* ask(conversation, "Two")).status).toBe("done");
      expect(requests).toBe(1);
    }).pipe(Effect.provide(RuntimeContext.phantom)),
  );

  it.effect("renders a section without its tag, and lets a hook write the summary", () =>
    Effect.gen(function* () {
      const prompts: Array<string> = [];
      let decision: "decline" | "summary" = "decline";
      class House extends Pi.Extension<House>()(
        "house",
        { sections: { plain: { text: "Plain text.", tag: false }, tagged: "Tagged text." } },
        Effect.succeed({
          sections: { rendered: { render: () => Effect.succeed("Rendered text."), tag: false } },
          hooks: {
            beforeCompact: () =>
              Effect.sync(() =>
                decision === "decline"
                  ? ({ kind: "decline" } as const)
                  : ({ kind: "summary", summary: "We agreed on a title." } as const),
              ),
          },
        }),
      ) {}
      const model = answering((prompt) => Effect.sync(() => (prompts.push(prompt), says("Done."))));
      const harness = yield* Pi.Harness({ models: [Writer], extensions: [House] }).pipe(
        Effect.provide(Layer.mergeAll(model, Pi.MemoryStorage)),
      );
      const conversation = yield* harness.createConversation({
        compaction: { keepRecentTokens: 1 },
      });
      yield* ask(conversation, "One");
      yield* ask(conversation, "Two");
      expect(prompts[0]).toContain("Plain text.");
      expect(prompts[0]).toContain("Rendered text.");
      expect(prompts[0]).toContain("<tagged>");
      expect(prompts[0]).not.toMatch(/<plain>|<rendered>/);

      const compacted = Effect.gen(function* () {
        yield* conversation.compact();
        yield* conversation.waitForIdle;
        return JSON.stringify((yield* conversation.context).messages);
      });
      expect(yield* compacted).not.toContain("We agreed on a title.");
      decision = "summary";
      expect(yield* compacted).toContain("We agreed on a title.");
      // Neither asked the model.
      expect(prompts.length).toBe(2);
    }).pipe(Effect.provide(RuntimeContext.phantom)),
  );

  it.effect("offers the tools an extension is given at runtime, until they are replaced", () =>
    Effect.gen(function* () {
      const ran: Array<string> = [];
      const connected = (name: string) =>
        AI.Tool(
          name,
          { description: name, parameters: Schema.Struct({}), success: Schema.Void },
          () => Effect.sync(() => void ran.push(name)),
        );
      class Connections extends Pi.Extension<Connections>()("connections", {
        sections: { connections: "Use what the user connected." },
        tools: [Review],
      }) {}
      class Absent extends Pi.Extension<Absent>()("absent", {}) {}
      const replies = [calls("calendar"), says("Done."), calls("mail"), says("Done.")];
      const model = answering(() => Effect.sync(() => replies.shift() ?? says("Done.")));
      const harness = yield* Pi.Harness({ models: [Writer], extensions: [Connections] }).pipe(
        Effect.provide(Layer.mergeAll(model, Pi.MemoryStorage)),
      );
      const offered = Effect.fn(function* (conversation: Pi.Conversation) {
        return (yield* conversation.agent).tools.map((tool) => tool.name).sort();
      });
      const conversation = yield* harness.createConversation({ name: "a" });
      const exact = yield* harness.createConversation({ name: "b", tools: [Review] });

      yield* harness.replaceExtensionTools(Connections, [connected("calendar")]);
      expect(yield* offered(conversation)).toEqual(["calendar", "review"]);
      expect(yield* offered(exact)).toEqual(["review"]);
      yield* exact.configure({ extensions: { add: [Connections] } });
      expect(yield* offered(exact)).toEqual(["calendar", "review"]);
      yield* ask(conversation, "One");

      // Its own tools and sections stay; what it was given before goes.
      yield* harness.replaceExtensionTools(Connections, [connected("mail")]);
      expect(yield* offered(conversation)).toEqual(["mail", "review"]);
      yield* ask(conversation, "Two");
      expect(ran).toEqual(["calendar", "mail"]);
      expect(JSON.stringify((yield* conversation.context).messages)).toContain(
        "Use what the user connected.",
      );

      // Refused, with nothing changed.
      const refused = (extension: Pi.AnyExtension, ...names: ReadonlyArray<string>) =>
        Effect.flip(harness.replaceExtensionTools(extension, names.map(connected)));
      expect((yield* refused(Connections, "review")).message).toContain("review");
      expect((yield* refused(Connections, "files", "files")).message).toContain("files");
      expect(yield* refused(Absent, "files")).toMatchObject({ _tag: "NotOnHarness" });
      expect(yield* offered(conversation)).toEqual(["mail", "review"]);
    }).pipe(Effect.provide(RuntimeContext.phantom)),
  );

  it.effect("ends the run a tool answers, and keeps its details from the model", () =>
    Effect.gen(function* () {
      const prompts: Array<string> = [];
      const tool = <const Name extends string>(
        name: Name,
        run: Effect.Effect<string, never, AI.ToolCall>,
      ) =>
        AI.Tool(
          name,
          {
            description: name,
            parameters: Schema.Struct({}),
            success: Schema.String,
            outputLimits: { maxLines: 2, retain: "tail" },
          },
          () => run,
        );
      const Send = tool(
        "send",
        Effect.gen(function* () {
          yield* AI.toolDetails({ messageId: "msg_1" });
          yield* AI.endRun;
          return "Sent";
        }),
      );
      const Log = tool("log", Effect.succeed("first line\nsecond line\nlast line"));
      const replies = [calls("send"), [...calls("send"), ...calls("log")], says("Done.")];
      const model = answering((prompt) =>
        Effect.sync(() => (prompts.push(prompt), replies.shift()!)),
      );
      const harness = yield* Pi.Harness({ models: [Writer], tools: [Send, Log] }).pipe(
        Effect.provide(Layer.mergeAll(model, Pi.MemoryStorage)),
      );
      const conversation = yield* harness.root();

      expect((yield* ask(conversation, "Send it.")).status).toBe("done");
      yield* conversation.waitForIdle;
      expect(prompts.length).toBe(1);
      expect(JSON.stringify(yield* conversation.entries({ limit: 10 }))).toContain("msg_1");

      // One call of the round did not ask, so the model answers it.
      expect((yield* ask(conversation, "Send it and read the log.")).status).toBe("done");
      expect(prompts.length).toBe(3);
      expect(prompts[2]).toContain("last line");
      expect(prompts[2]).not.toMatch(/first line|msg_1/);
    }).pipe(Effect.provide(RuntimeContext.phantom)),
  );

  it.effect("gives each call a task of its own, also when a model repeats a call id", () =>
    Effect.gen(function* () {
      const seen: Array<{ readonly callId: string; readonly taskId?: string }> = [];
      const Look = AI.Tool(
        "look",
        { description: "Look.", parameters: Schema.Struct({}), success: Schema.Void },
        () => Effect.map(AI.ToolCall, ({ callId, taskId }) => void seen.push({ callId, taskId })),
      );
      const replies = [calls("look"), says("Done."), calls("look"), says("Done.")];
      const harness = yield* Pi.Harness({ models: [Writer], tools: [Look] }).pipe(
        Effect.provide(
          Layer.mergeAll(
            answering(() => Effect.sync(() => replies.shift()!)),
            Pi.MemoryStorage,
          ),
        ),
      );
      const conversation = yield* harness.root();
      yield* ask(conversation, "One");
      yield* ask(conversation, "Two");
      expect(seen.map(({ callId }) => callId)).toEqual(["look", "look"]);
      expect(new Set(seen.map(({ taskId }) => taskId)).size).toBe(2);
      expect(seen.every(({ taskId }) => taskId !== undefined)).toBe(true);
    }).pipe(Effect.provide(RuntimeContext.phantom)),
  );
});

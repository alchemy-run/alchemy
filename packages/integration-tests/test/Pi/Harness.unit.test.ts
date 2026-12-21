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
              const parts: Response.StreamPartEncoded[] =
                round === 1
                  ? [
                      {
                        type: "tool-call",
                        id: "r",
                        name: "review",
                        params: {},
                        providerExecuted: false,
                      },
                    ]
                  : [
                      { type: "text-start", id: "t" },
                      { type: "text-delta", id: "t", delta: round === 2 ? "Draft" : "Published" },
                      { type: "text-end", id: "t" },
                    ];
              return Stream.fromIterable(parts);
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
});

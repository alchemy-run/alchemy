import * as AI from "@alchemy.run/ai";
import { LanguageModel, Response } from "effect/ai";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
export class Editor extends AI.Process<Editor>()("Editor", {}) {}
export const EditorLive = Editor.toLayer({ description: "Edit files." })`
  Edit the workspace with ${AI.CodingTools}.
`;

export class Scripted extends AI.Model<Scripted>()("scripted") {}

const usage = Response.Usage.make({
  inputTokens: { total: 1, uncached: 1, cacheRead: undefined, cacheWrite: undefined },
  outputTokens: { total: 1, text: 1, reasoning: undefined },
});

export const file = "notes/status.txt";
const steps = [
  { name: "write", params: { path: file, content: "draft" } },
  { name: "edit", params: { path: file, oldText: "draft", newText: "ready" } },
  { name: "read", params: { path: file } },
  { name: "bash", params: { command: "cat notes/status.txt" } },
];

export const model = Scripted.layer(
  Layer.effect(
    LanguageModel.LanguageModel,
    LanguageModel.make({
      generateText: () => Effect.die("Expected a streamed turn"),
      streamText: ({ prompt }) => {
        const lastUser = prompt.content.findLastIndex((message) => message.role === "user");
        const turn = prompt.content.slice(lastUser);
        const results = turn.flatMap((message) =>
          message.role === "tool"
            ? message.content.filter((part) => part.type === "tool-result")
            : [],
        );
        const userText = turn
          .filter((message) => message.role === "user")
          .map((message) => JSON.stringify(message.content))
          .join(" ");
        const value = userText.includes("second status") ? "second" : "ready";
        const step = userText.includes("verify isolation")
          ? (results.length === 0 ? { name: "bash", params: { command: "cat notes/status.txt" } } : undefined)
          : results.length === 1
          ? { name: "edit", params: { path: file, oldText: "draft", newText: value } }
          : steps[results.length];
        return step
          ? Stream.make<Array<Response.StreamPartEncoded>>(
              { type: "tool-call", id: "toolu_" + step.name, ...step },
              { type: "finish", reason: "tool-calls", usage },
            )
          : Stream.make<Array<Response.StreamPartEncoded>>(
              { type: "text-start", id: "reply" },
              { type: "text-delta", id: "reply", delta: String(results.at(-1)?.result) },
              { type: "text-end", id: "reply" },
              { type: "finish", reason: "stop", usage },
            );
      },
    }),
  ),
);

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
const steps = (value: string) => [
  { name: "Write", params: { file_path: file, content: "draft" } },
  { name: "Edit", params: { file_path: file, old_string: "draft", new_string: value } },
  { name: "Read", params: { file_path: file } },
  { name: "Bash", params: { command: "cat notes/status.txt" } },
];

/** Calls `toolName` with `code`, makes the calls of a given plan, or runs the steps above. */
export const scripted = (
  code?: string | ReadonlyArray<{ name: string; params: object }>,
  toolName = "exec",
) =>
  Scripted.layer(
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
          const userText = JSON.stringify(turn[0]?.content);
          const plan = steps(userText.includes("second status") ? "second" : "ready");
          const verify = userText.includes("verify isolation");
          const step = (
            typeof code === "string"
              ? [{ name: toolName, params: { code } }]
              : (code ?? (verify ? plan.slice(-1) : plan))
          )[results.length];
          return step
            ? Stream.make<Array<Response.StreamPartEncoded>>(
                {
                  type: "tool-call",
                  id: "toolu_" + lastUser + "_" + step.name,
                  ...step,
                },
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

export const model = scripted();

import * as AI from "@alchemy.run/ai";
import { HarnessLive, nativeModel } from "@alchemy.run/nanocode";
import { SqliteStorage } from "@alchemy.run/nanocode/Bun";
import { test, expect, describe } from "@alchemy.run/test";
import { RuntimeContext } from "alchemy/RuntimeContext";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";

class Direct extends AI.Model<Direct>()("direct") {}
class Agent extends (AI.Process<Agent>()("Native", {
  description: "Test native dispatch.",
})`Answer simply.`) {}

const claude = [
  {
    type: "message_start",
    message: {
      id: "msg_1",
      model: "claude-haiku-5-5",
      type: "message",
      role: "assistant",
      content: [],
      usage: { input_tokens: 1, output_tokens: 0 },
    },
  },
  { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
  { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "Hello" } },
  { type: "content_block_stop", index: 0 },
  { type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: 1 } },
  { type: "message_stop" },
];
const item = {
  id: "msg_1",
  role: "assistant",
  type: "message",
  content: [{ type: "output_text", text: "Hello" }],
  status: "completed",
};
const codex = [
  { type: "response.created", response: { id: "resp_1", status: "in_progress" } },
  {
    type: "response.output_item.added",
    output_index: 0,
    item: { ...item, content: [], status: "in_progress" },
  },
  {
    type: "response.output_text.delta",
    content_index: 0,
    delta: "Hello",
    item_id: item.id,
    output_index: 0,
  },
  { type: "response.output_item.done", output_index: 0, item },
  {
    type: "response.completed",
    response: {
      id: "resp_1",
      status: "completed",
      output: [item],
      usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 },
    },
  },
];
const gemini = [
  {
    candidates: [{ content: { parts: [{ text: "Hello" }], role: "model" }, finishReason: "STOP" }],
    usageMetadata: { candidatesTokenCount: 1, promptTokenCount: 1, totalTokenCount: 2 },
  },
];

describe("Native AI.Process", { tags: ["unit", "provider:nanocode"] }, () => {
  for (const [provider, model, origin, header, frames] of [
    ["claude", "claude-haiku-5-5", "https://api.anthropic.com", "x-api-key", claude],
    ["pi", "claude-haiku-5-5", "https://api.anthropic.com", "x-api-key", claude],
    ["codex", "gpt-6.1-sol", "https://api.openai.com", "authorization", codex],
    [
      "antigravity",
      "gemini-4-neon",
      "https://generativelanguage.googleapis.com",
      "x-goog-api-key",
      gemini,
    ],
  ] as const) {
    test.effect(
      provider + " authenticates at dispatch and replays the persisted answer",
      () => {
        const requests: Request[] = [];
        let body = "";
        const live = nativeModel(Direct, {
          provider,
          model,
          apiKey: Redacted.make("test-key"),
          fetch: async (request) => {
            requests.push(request);
            body = await request.text();
            return new Response(
              frames
                .map(
                  (frame) =>
                    ("type" in frame ? "event: " + frame.type + "\n" : "") +
                    "data: " +
                    JSON.stringify(frame) +
                    "\n\n",
                )
                .join(""),
              { headers: { "content-type": "text/event-stream" } },
            );
          },
        });
        return Effect.gen(function* () {
          const session = (yield* Agent).get("one");
          const ask = session.prompt("hi", { requestId: "initial" });
          expect((yield* ask).text).toBe("Hello");
          expect((yield* ask).text).toBe("Hello");
          expect(requests).toHaveLength(1);
          const [request] = requests;
          expect(new URL(request!.url).origin).toBe(origin);
          expect(request!.headers.get(header)).toBe(
            header === "authorization" ? "Bearer test-key" : "test-key",
          );
          expect(request!.redirect).toBe("error");
          expect(body).not.toContain("test-key");
        }).pipe(
          Effect.provide(
            Layer.mergeAll(HarnessLive, AI.DefaultModel(Direct), RuntimeContext.phantom).pipe(
              Layer.provideMerge(Layer.mergeAll(live, SqliteStorage(":memory:"))),
            ),
          ),
        );
      },
      { timeout: 10000 },
    );
  }
});

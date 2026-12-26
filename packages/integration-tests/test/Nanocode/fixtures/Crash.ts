import * as AI from "@alchemy.run/ai";
import { Contracts, currentSession, harness, nativeModel } from "@alchemy.run/nanocode";
import { SqliteStorage } from "@alchemy.run/nanocode/Bun";
import * as BunServices from "@effect/platform-bun/BunServices";
import { RuntimeContext } from "alchemy/RuntimeContext";
import { LanguageModel, Response } from "effect/ai";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

// Usage: Crash.ts <db> <mode> <tenant>. The first run crashes inside an
// external write after it lands; the second run restarts from the same db.
const [path, mode, tenant] = Bun.argv.slice(2);
const cell = ["cell", "cell-drift", "codex", "gemini-cell"].includes(mode!);
const gemini = mode!.startsWith("gemini");
const receipt = (session: string, call: string) =>
  path + "." + session + "." + encodeURIComponent(call);
class Charge extends AI.Tool<Charge>()("charge", {
  description: "Charge once.",
  parameters: Schema.Struct({ nonce: Schema.optional(Schema.Number) }),
  success: Schema.String,
}) {}
const fs = await Effect.runPromise(FileSystem.FileSystem.pipe(Effect.provide(BunServices.layer)));
const charge = Charge.make(
  Effect.fn(function* () {
    const { callId } = yield* AI.ToolCall;
    if (callId === "toolu_declined") return yield* Effect.die(new Error("declined"));
    const { id } = yield* currentSession;
    yield* fs
      .writeFileString(receipt(id, callId), "receipt-" + tenant + " " + callId, { flag: "wx" })
      .pipe(Effect.orDie);
    console.log("charge", callId);
    process.exit(23);
  }),
);
class Cashier extends (AI.Process<Cashier>()("Cashier", {
  description: "Charge once.",
})`Use ${cell ? AI.CodeMode(Charge) : Charge}.`) {}
class Model extends AI.Model<Model>()("cashier") {}
const usage = Response.Usage.make({
  inputTokens: { total: 1, uncached: 1, cacheRead: undefined, cacheWrite: undefined },
  outputTokens: { total: 1, text: 1, reasoning: undefined },
});
// A cell whose nested input changes when the cell is replayed.
const code =
  mode === "cell-drift"
    ? "text(await tools.charge({ nonce: Math.random() }))"
    : "text(await tools.charge({}))";
const simulated = Model.layer(
  Layer.effect(
    LanguageModel.LanguageModel,
    LanguageModel.make({
      generateText: () => Effect.die("Expected a streamed turn"),
      streamText: ({ prompt }) => {
        const results = prompt.content
          .flatMap((m) => (m.role === "tool" ? m.content : []))
          .filter((p) => p.type === "tool-result");
        const result = results.find((p) => p.id === "toolu_once");
        return result
          ? Stream.make<Array<Response.StreamPartEncoded>>(
              { type: "text-start", id: "a" },
              { type: "text-delta", id: "a", delta: String(result.result) },
              { type: "text-end", id: "a" },
              { type: "finish", reason: "stop", usage },
            )
          : Stream.make<Array<Response.StreamPartEncoded>>(
              {
                type: "tool-call",
                name: cell ? "exec" : "charge",
                id: mode === "receipt" && !results.length ? "toolu_declined" : "toolu_once",
                params: cell ? { code } : {},
              },
              { type: "finish", reason: "tool-calls", usage },
            );
      },
    }),
  ),
);
// Gemini's API carries no function call IDs, so the replayed request names
// results only by function name and position.
type Part = {
  text?: string;
  functionCall?: { name: string; args: unknown };
  functionResponse?: { name: string; response: { output?: string; error?: string } };
};
const frame = (parts: Part[]) =>
  "data: " +
  JSON.stringify({
    candidates: [{ content: { parts, role: "model" }, finishReason: "STOP" }],
    usageMetadata: { candidatesTokenCount: 1, promptTokenCount: 1, totalTokenCount: 2 },
  }) +
  "\n\n";
const native = nativeModel(Model, {
  provider: "antigravity",
  model: "gemini-4-neon",
  code_mode: cell,
  egress: { type: "direct", apiKey: Redacted.make("test-key") },
  fetch: async (request) => {
    const { contents } = (await request.json()) as { contents: Array<{ parts: Part[] }> };
    const responses = contents
      .flatMap((content) => content.parts)
      .flatMap((part) => (part.functionResponse ? [part.functionResponse] : []));
    const parts: Part[] = responses.length
      ? [
          {
            text: responses
              .map((r) => r.response.output ?? "error: " + r.response.error)
              .join("\n"),
          },
        ]
      : Array.from({ length: mode === "gemini-pair" ? 2 : 1 }, (_, nonce) => ({
          functionCall: cell
            ? { name: "exec", args: { code } }
            : { name: "charge", args: mode === "gemini-pair" ? { nonce } : {} },
        }));
    return new globalThis.Response(frame(parts), {
      headers: { "content-type": "text/event-stream" },
    });
  },
});
const codex = nativeModel(Model, {
  provider: "codex",
  model: "gpt-5.4-mini",
  code_mode: true,
  codex_orchestration: "code_mode",
  egress: { type: "direct", apiKey: Redacted.make("test-key") },
  fetch: async (request) => {
    const { input } = (await request.json()) as {
      input: Array<{ type: string; output?: unknown }>;
    };
    const result = input.find((part) => part.type === "custom_tool_call_output");
    const text = JSON.stringify(result?.output);
    const item = result
      ? {
          type: "message",
          id: "msg_1",
          role: "assistant",
          content: [{ type: "output_text", text }],
          status: "completed",
        }
      : {
          type: "custom_tool_call",
          id: "ctc_1",
          call_id: "toolu_once",
          name: "exec",
          input: code,
          status: "completed",
        };
    const events = [
      { type: "response.created", response: { id: "resp_1", status: "in_progress" } },
      {
        type: "response.output_item.added",
        output_index: 0,
        item: { ...item, ...(result ? { content: [] } : { input: "" }), status: "in_progress" },
      },
      {
        type: result ? "response.output_text.delta" : "response.custom_tool_call_input.delta",
        item_id: item.id,
        output_index: 0,
        content_index: 0,
        delta: result ? text : code,
      },
      { type: "response.output_item.done", output_index: 0, item },
      {
        type: "response.completed",
        response: {
          id: "resp_1",
          output: [item],
          status: "completed",
          usage: { input_tokens: 1, output_tokens: 1 },
        },
      },
    ];
    return new globalThis.Response(
      events.map((e) => "data: " + JSON.stringify(e) + "\n\n").join(""),
      { headers: { "content-type": "text/event-stream" } },
    );
  },
});
const live = Layer.mergeAll(
  harness({
    recover:
      mode === "unknown"
        ? undefined
        : (name, _signal, context) => {
            console.log("recover", name, context.call_id);
            if (mode === "running") return Effect.succeed(Contracts.running);
            return fs.readFileString(receipt(context.session_id, context.call_id));
          },
  }),
  AI.DefaultModel(Model),
  RuntimeContext.phantom,
).pipe(
  Layer.provideMerge(
    Layer.mergeAll(
      charge,
      gemini ? native : mode === "codex" ? codex : simulated,
      SqliteStorage(path!),
    ),
  ),
);
await Effect.runPromise(
  Effect.gen(function* () {
    const session = (yield* Cashier).get(tenant!);
    const reply = yield* session.prompt("Charge.", { requestId: "initial" });
    console.log("reply", reply.text);
  }).pipe(Effect.provide(live)),
);

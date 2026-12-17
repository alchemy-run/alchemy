import * as AI from "@alchemy.run/ai";
import { currentSession, harness, nativeModel } from "@alchemy.run/nanocode";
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
const cell = mode === "cell" || mode === "cell-drift";
const gemini = mode === "gemini" || mode === "gemini-pair";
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
  code_mode: false,
  apiKey: Redacted.make("test-key"),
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
          functionCall: { name: "charge", args: mode === "gemini-pair" ? { nonce } : {} },
        }));
    return new globalThis.Response(frame(parts), {
      headers: { "content-type": "text/event-stream" },
    });
  },
});
const live = Layer.mergeAll(
  harness({
    recover:
      mode === "unknown"
        ? undefined
        : (name, _signal, context) => {
            console.log("recover", name, context.call_id);
            return fs.readFileString(receipt(context.session_id, context.call_id));
          },
  }),
  AI.DefaultModel(Model),
  RuntimeContext.phantom,
).pipe(
  Layer.provideMerge(Layer.mergeAll(charge, gemini ? native : simulated, SqliteStorage(path!))),
);
await Effect.runPromise(
  Effect.gen(function* () {
    const session = (yield* Cashier).get(tenant!);
    const reply = yield* session.prompt("Charge.", { requestId: "initial" });
    console.log("reply", reply.text);
  }).pipe(Effect.provide(live)),
);

import * as AI from "@alchemy.run/ai";
import { currentSession, harness } from "@alchemy.run/nanocode";
import { SqliteStorage } from "@alchemy.run/nanocode/Bun";
import * as BunServices from "@effect/platform-bun/BunServices";
import { RuntimeContext } from "alchemy/RuntimeContext";
import { LanguageModel, Response } from "effect/ai";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

const [path, mode, tenant] = Bun.argv.slice(2);
const cell = mode === "cell";
const receipt = (session: string, call: string) =>
  path + "." + session + "." + encodeURIComponent(call);
class Charge extends AI.Tool<Charge>()("charge", {
  description: "Charge once.",
  parameters: Schema.Struct({}),
  success: Schema.String,
}) {}
const fs = await Effect.runPromise(FileSystem.FileSystem.pipe(Effect.provide(BunServices.layer)));
const charge = Charge.make(
  Effect.fn(function* () {
    const { callId } = yield* AI.ToolCall;
    if (callId === "toolu_declined") return yield* Effect.die(new Error("declined"));
    const { id } = yield* currentSession;
    yield* fs
      .writeFileString(receipt(id, callId), "receipt-" + tenant, { flag: "wx" })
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
const model = Model.layer(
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
                params: cell ? { code: "text(await tools.charge({}))" } : {},
              },
              { type: "finish", reason: "tool-calls", usage },
            );
      },
    }),
  ),
);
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
).pipe(Layer.provideMerge(Layer.mergeAll(charge, model, SqliteStorage(path!))));
await Effect.runPromise(
  Effect.gen(function* () {
    const session = (yield* Cashier).get(tenant!);
    const reply = yield* session.prompt("Charge.", { requestId: "initial" });
    console.log("reply", reply.text);
  }).pipe(Effect.provide(live)),
);

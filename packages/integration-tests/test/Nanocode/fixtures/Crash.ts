import * as AI from "@alchemy.run/ai";
import { harness } from "@alchemy.run/nanocode";
import { SqliteStorage } from "@alchemy.run/nanocode/Bun";
import { RuntimeContext } from "alchemy/RuntimeContext";
import { LanguageModel, Response } from "effect/ai";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

const [path, mode] = Bun.argv.slice(2);
class Charge extends AI.Tool<Charge>()("charge", {
  description: "Charge once.",
  parameters: Schema.Struct({}),
  success: Schema.String,
}) {}
const charge = Charge.make(
  Effect.fn(function* () {
    const { callId } = yield* AI.ToolCall;
    console.log("charge", callId);
    process.exit(23);
  }),
);
class Cashier extends (AI.Process<Cashier>()("Cashier", {
  description: "Charge once.",
})`Use ${Charge}.`) {}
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
        const result = prompt.content
          .flatMap((m) => (m.role === "tool" ? m.content : []))
          .find((p) => p.type === "tool-result");
        return result
          ? Stream.make<Array<Response.StreamPartEncoded>>(
              { type: "text-start", id: "a" },
              { type: "text-delta", id: "a", delta: String(result.result) },
              { type: "text-end", id: "a" },
              { type: "finish", reason: "stop", usage },
            )
          : Stream.make<Array<Response.StreamPartEncoded>>(
              { type: "tool-call", name: "charge", id: "toolu_once", params: {} },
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
        : async (name, _signal, context) => {
            console.log("recover", name, context.call_id);
            return "receipt-42";
          },
  }),
  AI.DefaultModel(Model),
  RuntimeContext.phantom,
).pipe(Layer.provideMerge(Layer.mergeAll(charge, model, SqliteStorage(path!))));
await Effect.runPromise(
  Effect.gen(function* () {
    const session = (yield* Cashier).get("one");
    const reply = yield* session.prompt("Charge.", { requestId: "initial" });
    console.log("reply", reply.text);
  }).pipe(Effect.provide(live)),
);

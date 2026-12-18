import * as AI from "@alchemy.run/ai";
import { ToolWorker, currentToolCall } from "@alchemy.run/nanocode/Cloudflare/ToolWorker";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as RpcMiddleware from "effect/rpc/RpcMiddleware";
import * as Schema from "effect/Schema";

class Receipt extends AI.ThreadState("receipt", { schema: Schema.String, initial: "" }) {}
class Permit extends RpcMiddleware.Service<Permit>()("Permit") {}
class Confirm extends AI.Tool<Confirm>()("confirm", {
  description: "Confirm a lookup",
  parameters: Schema.Struct({}),
  success: Schema.String,
  middleware: [Permit],
}) {}

export default ToolWorker(
  "ConfirmTools",
  {
    main: import.meta.url,
    tools: [AI.ToolGroup(AI.ToolGroup(Confirm))],
    recover: ({ context }) =>
      Effect.map(Receipt, (id) =>
        context.call_id === "pending"
          ? { status: "running" as const }
          : id === context.call_id
            ? { status: "confirmed" as const, receipt: "confirmed-record" }
            : { status: "unknown" as const },
      ),
  },
  Layer.merge(
    Layer.succeed(Permit, (effect) =>
      Effect.flatMap(currentToolCall, ({ grant }) =>
        grant === "writer" ? effect : Effect.die("Missing grant"),
      ),
    ),
    Confirm.make(
      Effect.fn(function* () {
        const { authority, grant, context } = yield* currentToolCall;
        const call = yield* AI.ToolCall;
        const sandbox = yield* AI.Sandbox;
        yield* sandbox.writeFile("/workspace/check.txt", "hello").pipe(Effect.orDie);
        const check = yield* sandbox.exec(["cat", "/workspace/check.txt"]).pipe(Effect.orDie);
        if (
          check.exitCode !== 0 ||
          check.stdout.trim() !== "hello" ||
          (yield* sandbox.readTextFile("/workspace/check.txt").pipe(Effect.orDie)) !== "hello"
        )
          return "failed";
        yield* Receipt.set(call.callId);
        return authority.account_id === "test" &&
          grant === "writer" &&
          call.callId === context.call_id &&
          call.conversationId === authority.session_id
          ? "confirmed-record"
          : "denied";
      }),
    ),
  ),
);

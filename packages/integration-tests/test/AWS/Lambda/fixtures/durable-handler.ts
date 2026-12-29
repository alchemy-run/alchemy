import * as Lambda from "@alchemy.run/aws/Lambda";
import { RuntimeContext } from "alchemy/RuntimeContext";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Schedule from "effect/Schedule";
import path from "pathe";

const main = path.resolve(import.meta.dirname, "durable-handler.ts");

/**
 * A three-operation durable orchestration: two checkpointed steps around a
 * durable sleep. The sleep suspends the execution (the invocation returns
 * PENDING) and Lambda re-invokes the function to resume, so a SUCCEEDED
 * result proves the full checkpoint/replay round-trip:
 *   invoke #1 — step "reserve" checkpoints, wait checkpoints, suspend
 *   invoke #2 — replay memoizes "reserve", runs "price", completes
 *
 * A DurableFunction IS the Lambda function (wrapper of AWS.Lambda.Function):
 * the wrapper sets `DurableConfig` at create time, disables the Function URL,
 * self-binds the checkpoint-protocol IAM, and vendors
 * `@aws/durable-execution-sdk-js` into the artifact automatically.
 */
export class DurableFlow extends Lambda.DurableFunction<DurableFlow>()("DurableFlow") {}

export default DurableFlow.make(
  {
    main,
    executionTimeout: Duration.hours(1),
    retentionPeriod: "1 day",
    // Per-invocation budget (each resume is its own invocation).
    timeout: Duration.seconds(60),
  },
  Effect.gen(function* () {
    const self = yield* Lambda.DurableFunctionScope;

    /**
     * Every handle method, called from inside the function with its own role: on
     * an execution it starts, and on `foreignArn`, another function's.
     */
    const manage = Effect.fn(function* (name: string, foreignArn: string) {
      const executionArn = yield* Lambda.Durable.step(
        "start",
        Effect.gen(function* () {
          yield* self.start({ name, params: { orderId: name, hold: true } });
          const { DurableExecutions } = yield* self.list({ name }).pipe(
            Effect.repeat({
              schedule: Schedule.spaced("1 second"),
              until: (page) => (page.DurableExecutions?.length ?? 0) > 0,
              times: 20,
            }),
          );
          return DurableExecutions![0]!.DurableExecutionArn;
        }).pipe(Effect.orDie),
      );
      const stopped = yield* Lambda.Durable.step(
        "stop",
        Effect.gen(function* () {
          yield* self.stop(executionArn);
          return (yield* self.get(executionArn)).Status;
        }).pipe(Effect.orDie),
      );
      const approval = yield* Lambda.Durable.waitForCallback<unknown>(
        "approval",
        (callbackId) =>
          self
            .sendCallbackHeartbeat(callbackId)
            .pipe(Effect.andThen(self.sendCallbackSuccess(callbackId, { ok: true })), Effect.orDie),
        { timeout: "2 minutes", heartbeatTimeout: "1 minute" },
      );
      const foreign = yield* Lambda.Durable.step(
        "foreign",
        Effect.all({
          get: self.get(foreignArn).pipe(
            Effect.as("allowed"),
            Effect.catch((error) => Effect.succeed(error._tag)),
          ),
          stop: self.stop(foreignArn).pipe(
            Effect.as("allowed"),
            Effect.catch((error) => Effect.succeed(error._tag)),
          ),
        }),
      );
      return { stopped, approval, foreign };
    });

    return Effect.fn(function* (input: { orderId: string; hold?: boolean; foreignArn?: string }) {
      if (input.hold) yield* Lambda.Durable.sleep("hold", "10 minutes");
      if (input.foreignArn) return yield* manage(`${input.orderId}-child`, input.foreignArn);
      const reserved = yield* Lambda.Durable.step(
        "reserve",
        Effect.succeed({ orderId: input.orderId, reserved: true }),
      );
      yield* Lambda.Durable.sleep("cooldown", "5 seconds");
      const total = yield* Lambda.Durable.step(
        "price",
        // Non-deterministic work belongs inside a step: the checkpointed
        // result replays identically on the resume invocation.
        Effect.sync(() => 40 + 2),
      );
      // Runtime-only code (binding clients, services colored with
      // `RuntimeContext`) must be callable from the durable body.
      const runtime = yield* Lambda.Durable.step(
        "runtime",
        Effect.gen(function* () {
          return (yield* RuntimeContext).Type;
        }),
      );
      return { orderId: reserved.orderId, reserved: reserved.reserved, total, runtime };
    });
  }),
);

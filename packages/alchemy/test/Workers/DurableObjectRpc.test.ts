import { describe, expect, it } from "@alchemy.run/test";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { TestClock } from "effect/testing";
import { DurableDeferred, Workflow, WorkflowEngine } from "effect/workflow";
import { RpcCallError } from "@/Rpc.ts";
import { makeDurableObjectEngine, type Namespace } from "@/Workers/DurableObjectEngine.ts";
import type { DurableObjectStorage } from "@/Workers/Workerd/DurableObjectStorage.ts";

class ClientState extends Context.Service<
  ClientState,
  { readonly storage: DurableObjectStorage }
>()("RetryClientState") {}
const Run = Workflow.make("RetryRpc", {
  payload: { id: Schema.String },
  idempotencyKey: (input) => input.id,
});
const decodeStart = Schema.decodeUnknownSync(
  Schema.Tuple([Schema.String, Schema.String, Schema.String]),
);
const decodeSignal = Schema.decodeUnknownSync(Schema.Tuple([Schema.String, Schema.String]));
type Method = "start" | "poll" | "resume" | "interrupt" | "interruptUnsafe" | "deferredDone";

describe("Durable Object workflow RPC recovery", { tags: ["unit", "local"] }, () => {
  for (const method of [
    "start",
    "poll",
    "resume",
    "interrupt",
    "interruptUnsafe",
    "deferredDone",
  ] as const) {
    it.effect(
      `recovers ${method} after a committed request loses its reply and breaks its stub`,
      () =>
        Effect.gen(function* () {
          const executions = new Map<string, string>();
          const signals = new Map<string, string>();
          let reset = false;
          let resumed = false;
          let interrupted = false;
          let unsafe = false;
          const namespace: Namespace = {
            getByName: (executionId) => {
              // A native transport reset permanently breaks this particular stub.
              // A new stub addresses the same object and its already committed work.
              let broken = false;
              const invoke = <A>(operation: Method, work: Effect.Effect<A>) =>
                Effect.gen(function* () {
                  if (broken) return yield* Effect.die(new Error("Native object reset"));
                  const value = yield* work;
                  if (!reset && operation === method) {
                    reset = true;
                    broken = true;
                    return yield* Effect.die(new Error("Native object reset"));
                  }
                  return value;
                });
              return {
                start: (...args) =>
                  invoke(
                    "start",
                    Effect.sync(() => {
                      const [id, payload] = decodeStart(args);
                      expect(id).toBe(executionId);
                      const retained = executions.get(id);
                      if (retained !== undefined) expect(payload).toBe(retained);
                      executions.set(id, payload);
                      return null;
                    }),
                  ),
                poll: () =>
                  invoke(
                    "poll",
                    Effect.sync(() => ({ started: executions.has(executionId), result: null })),
                  ),
                resume: () =>
                  invoke(
                    "resume",
                    Effect.sync(() => {
                      resumed = true;
                    }),
                  ),
                interrupt: () =>
                  invoke(
                    "interrupt",
                    Effect.sync(() => {
                      interrupted = true;
                    }),
                  ),
                interruptUnsafe: () =>
                  invoke(
                    "interruptUnsafe",
                    Effect.sync(() => {
                      unsafe = true;
                    }),
                  ),
                deferredDone: (...args) =>
                  invoke(
                    "deferredDone",
                    Effect.sync(() => {
                      const [name, exit] = decodeSignal(args);
                      signals.set(name, exit);
                    }),
                  ),
              };
            },
          };
          const engine = yield* WorkflowEngine.WorkflowEngine.pipe(
            Effect.provide(
              makeDurableObjectEngine({
                declare: () => Effect.succeed(namespace),
                state: ClientState,
              }),
            ),
          );
          yield* engine.register(Run, () => Effect.void);
          const executionId = yield* Run.executionId({ id: "original-request" });
          const start = engine.execute(Run, {
            executionId,
            payload: { id: "original-request" },
            discard: true,
          });
          if (method !== "start") yield* start;
          const operation =
            method === "start"
              ? start
              : method === "poll"
                ? engine.poll(Run, executionId).pipe(Effect.asVoid)
                : method === "deferredDone"
                  ? engine.deferredDone(DurableDeferred.make("signal"), {
                      workflowName: Run._tag,
                      executionId,
                      deferredName: "signal",
                      exit: Exit.void,
                    })
                  : engine[method](Run, executionId);
          const fiber = yield* operation.pipe(Effect.asVoid, Effect.forkScoped);
          yield* TestClock.adjust("1 second");
          expect(fiber.pollUnsafe()).toEqual(Exit.void);
          expect(executions.size).toBe(1);
          expect(executions.get(executionId)).toBe(JSON.stringify({ id: "original-request" }));
          if (method === "poll")
            expect(yield* engine.poll(Run, executionId)).toEqual(
              Option.some(Workflow.Suspended.make({})),
            );
          if (method === "resume") expect(resumed).toBe(true);
          if (method === "interrupt") expect(interrupted).toBe(true);
          if (method === "interruptUnsafe") expect(unsafe).toBe(true);
          if (method === "deferredDone") expect(signals.has("signal")).toBe(true);
        }),
    );
  }
  for (const wrapped of [false, true]) {
    it.effect(`does not amplify an explicit ${wrapped ? "wrapped" : "native"} overload`, () =>
      Effect.gen(function* () {
        let requests = 0;
        const native = Object.assign(new Error("Object is overloaded"), { overloaded: true });
        const failure = wrapped ? new RpcCallError({ method: "resume", cause: native }) : native;
        const engine = yield* WorkflowEngine.WorkflowEngine.pipe(
          Effect.provide(
            makeDurableObjectEngine({
              declare: () =>
                Effect.succeed({
                  getByName: () => ({
                    resume: () =>
                      Effect.suspend(() => {
                        requests += 1;
                        return Effect.fail(failure);
                      }),
                  }),
                }),
              state: ClientState,
            }),
          ),
        );
        yield* engine.register(Run, () => Effect.void);
        const fiber = yield* engine.resume(Run, "original-execution").pipe(Effect.forkScoped);
        yield* TestClock.adjust("1 second");
        const result = fiber.pollUnsafe();
        expect(result !== undefined && Exit.isFailure(result)).toBe(true);
        expect(requests).toBe(1);
      }),
    );
  }
});

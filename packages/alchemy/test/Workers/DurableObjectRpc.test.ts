import { describe, expect, it } from "@alchemy.run/test";
import * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import { TestClock } from "effect/testing";
import { DurableDeferred, Workflow, WorkflowEngine } from "effect/workflow";
import { RpcCallError } from "@/Rpc.ts";
import { makeDurableObjectEngine, type Namespace } from "@/Workers/DurableObjectEngine.ts";
import type { DurableObjectStorage } from "@/Workers/Workerd/DurableObjectStorage.ts";
import { makeRpcStub } from "@/Workers/Workerd/RpcStub.ts";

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
const decodeArgs = Schema.decodeUnknownSync(Schema.Array(Schema.String));
const isRetryable = Schema.is(Schema.Struct({ retryable: Schema.Literal(true) }));
type Stub = ReturnType<Namespace["getByName"]>;
type Method = "start" | "poll" | "resume" | "interrupt" | "interruptUnsafe" | "deferredDone";
interface Attempt {
  readonly method: Method;
  readonly executionId: string;
  readonly stubId: number;
  readonly args: ReadonlyArray<string>;
  readonly outcome: "reply-lost" | "before-commit" | "broken-stub" | "replied";
}
const makeEngine = (namespace: Namespace) =>
  WorkflowEngine.WorkflowEngine.pipe(
    Effect.provide(
      makeDurableObjectEngine({
        declare: () => Effect.succeed(namespace),
        state: ClientState,
      }),
    ),
  );
const reset = () =>
  Object.assign(new Error("Native object reset"), { durableObjectReset: true, retryable: true });

const failureCause = <A, E>(result: Exit.Exit<A, E> | undefined) => {
  expect(result).toBeDefined();
  if (result === undefined || Exit.isSuccess(result))
    throw new Error("Expected a completed failure");
  return result.cause;
};

const expectDefect = <A, E>(result: Exit.Exit<A, E> | undefined, error: Error) => {
  const cause = failureCause(result);
  expect(Cause.hasDies(cause)).toBe(true);
  expect(Cause.squash(cause)).toBe(error);
};

const expectRpcCause = <A, E>(
  result: Exit.Exit<A, E> | undefined,
  native: Error,
  died: boolean,
) => {
  const cause = failureCause(result);
  expect(Cause.hasDies(cause)).toBe(died);
  expect(Cause.hasFails(cause)).toBe(!died);
  const error = Cause.squash(cause);
  expect(error).toBeInstanceOf(RpcCallError);
  if (!(error instanceof RpcCallError)) throw new Error("Expected an RPC transport failure");
  expect(error.method).toBe("resume");
  expect(error.cause).toBe(native);
};

describe("Durable Object workflow RPC recovery", { tags: ["unit", "local"] }, () => {
  const methods: ReadonlyArray<Method> = [
    "start",
    "poll",
    "resume",
    "interrupt",
    "interruptUnsafe",
    "deferredDone",
  ];
  const cases = [
    ...methods.map((method) => ({ method, beforeCommit: false })),
    { method: "start" as const, beforeCommit: true },
  ];
  for (const { method, beforeCommit } of cases) {
    it.effect(
      `recovers ${method} after a reset ${beforeCommit ? "before commit" : "loses a committed reply"}`,
      () =>
        Effect.gen(function* () {
          const executions = new Map<
            string,
            { readonly payload: string; readonly parent: string }
          >();
          const signals = new Map<string, string>();
          const resumed = new Set<string>();
          const interrupted = new Set<string>();
          const unsafe = new Set<string>();
          const attempts: Attempt[] = [];
          let armed = true;
          let nextStubId = 0;
          const engine = yield* makeEngine({
            getByName: (executionId) => {
              const stubId = nextStubId++;
              let broken = false;
              const invoke =
                <A>(operation: Method, work: (args: ReadonlyArray<unknown>) => A) =>
                async (...args: ReadonlyArray<unknown>) => {
                  const request = {
                    method: operation,
                    executionId,
                    stubId,
                    args: decodeArgs(args),
                  };
                  if (broken) {
                    attempts.push({ ...request, outcome: "broken-stub" });
                    throw reset();
                  }
                  if (armed && operation === method && beforeCommit) {
                    armed = false;
                    broken = true;
                    attempts.push({ ...request, outcome: "before-commit" });
                    throw reset();
                  }
                  const value = work(args);
                  if (armed && operation === method) {
                    armed = false;
                    broken = true;
                    attempts.push({ ...request, outcome: "reply-lost" });
                    throw reset();
                  }
                  attempts.push({ ...request, outcome: "replied" });
                  return value;
                };
              // Exercise the real RPC adapter at its untyped native-method boundary.
              return makeRpcStub<Stub>({
                start: invoke("start", (args) => {
                  const [id, payload, parent] = decodeStart(args);
                  expect(id).toBe(executionId);
                  const retained = executions.get(id);
                  if (retained !== undefined) expect({ payload, parent }).toEqual(retained);
                  executions.set(id, { payload, parent });
                  return null;
                }),
                poll: invoke("poll", () => ({
                  started: executions.has(executionId),
                  result: null,
                })),
                resume: invoke("resume", () => {
                  resumed.add(executionId);
                }),
                interrupt: invoke("interrupt", () => {
                  interrupted.add(executionId);
                }),
                interruptUnsafe: invoke("interruptUnsafe", () => {
                  unsafe.add(executionId);
                }),
                deferredDone: invoke("deferredDone", (args) => {
                  const [name, exit] = decodeSignal(args);
                  if (!signals.has(name)) signals.set(name, exit);
                }),
              });
            },
          });
          yield* engine.register(Run, () => Effect.void);
          const executionId = yield* Run.executionId({ id: "original-request" });
          const parentScope = yield* Scope.make();
          yield* Effect.addFinalizer((exit) => Scope.close(parentScope, exit));
          const parent = WorkflowEngine.WorkflowInstance.initial(Run, "original-parent", {
            scope: parentScope,
          });
          const start = engine
            .execute(Run, {
              executionId,
              payload: { id: "original-request" },
              discard: true,
            })
            .pipe(Effect.provideService(WorkflowEngine.WorkflowInstance, parent));
          if (method !== "start") yield* start;
          const operation =
            method === "start"
              ? start.pipe(Effect.asVoid)
              : method === "poll"
                ? engine.poll(Run, executionId).pipe(
                    Effect.tap((value) =>
                      Effect.sync(() => {
                        expect(value).toEqual(Option.some(Workflow.Suspended.make({})));
                      }),
                    ),
                    Effect.asVoid,
                  )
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
          const calls = attempts.filter((attempt) => attempt.method === method);
          expect(calls).toHaveLength(2);
          expect(calls[0]?.outcome).toBe(beforeCommit ? "before-commit" : "reply-lost");
          expect(calls[1]?.outcome).toBe("replied");
          expect(calls[0]?.stubId).not.toBe(calls[1]?.stubId);
          expect(calls.map((call) => call.executionId)).toEqual([executionId, executionId]);
          expect(calls[0]?.args).toEqual(calls[1]?.args);
          expect(executions.size).toBe(1);
          expect(executions.get(executionId)).toEqual({
            payload: JSON.stringify({ id: "original-request" }),
            parent: JSON.stringify({ workflowName: Run._tag, executionId: "original-parent" }),
          });
          if (method === "resume") expect([...resumed]).toEqual([executionId]);
          if (method === "interrupt") expect([...interrupted]).toEqual([executionId]);
          if (method === "interruptUnsafe") expect([...unsafe]).toEqual([executionId]);
          if (method === "deferredDone") {
            expect(calls[0]?.args[0]).toBe("signal");
            expect(signals.get("signal")).toBe(calls[0]?.args[1]);
          }
        }),
    );
  }

  it.effect("refuses an unregistered workflow before acquiring a stub or entering backoff", () =>
    Effect.gen(function* () {
      let acquisitions = 0;
      const engine = yield* makeEngine({
        getByName: () => {
          acquisitions += 1;
          return {};
        },
      });
      const fiber = yield* engine.resume(Run, "missing").pipe(Effect.forkScoped);
      yield* TestClock.adjust(0);
      const result = fiber.pollUnsafe() ?? Exit.void;
      expect(Exit.isFailure(result)).toBe(true);
      if (Exit.isFailure(result)) expect(Cause.squash(result.cause)).toBeInstanceOf(Error);
      expect(acquisitions).toBe(0);
    }),
  );

  for (const phase of ["acquisition", "invocation", "declared-failure"] as const) {
    it.effect(`does not retry a permanent local ${phase} failure`, () =>
      Effect.gen(function* () {
        let attempts = 0;
        const failure = new Error("Permanent local failure");
        const engine = yield* makeEngine({
          getByName: () => {
            if (phase === "acquisition") {
              attempts += 1;
              throw failure;
            }
            return {
              resume: () => {
                attempts += 1;
                if (phase === "invocation") throw failure;
                return Effect.fail(failure);
              },
            };
          },
        });
        yield* engine.register(Run, () => Effect.void);
        const fiber = yield* engine.resume(Run, "original-execution").pipe(Effect.forkScoped);
        yield* TestClock.adjust("2 minutes");
        expectDefect(fiber.pollUnsafe(), failure);
        expect(attempts).toBe(1);
      }),
    );
  }

  for (const wrapped of [false, true]) {
    it.effect(
      `preserves an explicit ${wrapped ? "wrapped" : "direct"} overload without another engine attempt`,
      () =>
        Effect.gen(function* () {
          let requests = 0;
          const native = Object.assign(new Error("Object is overloaded"), {
            overloaded: true,
            retryable: true,
          });
          const failure = wrapped ? new RpcCallError({ method: "resume", cause: native }) : native;
          const engine = yield* makeEngine({
            getByName: () => ({
              resume: () =>
                Effect.suspend(() => {
                  requests += 1;
                  return Effect.fail(failure);
                }),
            }),
          });
          yield* engine.register(Run, () => Effect.void);
          const fiber = yield* engine.resume(Run, "original-execution").pipe(Effect.forkScoped);
          yield* TestClock.adjust("2 minutes");
          expectDefect(fiber.pollUnsafe(), failure);
          expect(requests).toBe(1);
        }),
    );
  }

  for (const transportRetries of [false, true]) {
    it.effect(
      `adds no engine overload retries when the real adapter ${transportRetries ? "has its own retry policy" : "returns the failure directly"}`,
      () =>
        Effect.gen(function* () {
          let requests = 0;
          let acquisitions = 0;
          const native = Object.assign(new Error("Object is overloaded"), {
            overloaded: true,
            retryable: true,
          });
          const stub = () =>
            makeRpcStub<Stub>(
              {
                resume: async () => {
                  requests += 1;
                  throw native;
                },
              },
              {
                // Standalone workerd can retry a moved target before the engine sees it.
                stale: transportRetries ? isRetryable : () => false,
              },
            );
          const baseline = yield* stub().resume().pipe(Effect.forkScoped);
          yield* TestClock.adjust("2 minutes");
          expectRpcCause(baseline.pollUnsafe(), native, false);
          const transportAttempts = requests;
          requests = 0;
          const engine = yield* makeEngine({
            getByName: () => {
              acquisitions += 1;
              return stub();
            },
          });
          yield* engine.register(Run, () => Effect.void);
          const fiber = yield* engine.resume(Run, "original-execution").pipe(Effect.forkScoped);
          yield* TestClock.adjust("2 minutes");
          expectRpcCause(fiber.pollUnsafe(), native, true);
          expect(requests).toBe(transportAttempts);
          expect(acquisitions).toBe(1);
        }),
    );
  }

  it.effect("cancels backoff without acquiring another stub or making another request", () =>
    Effect.gen(function* () {
      let requests = 0;
      let acquisitions = 0;
      const failure = new RpcCallError({ method: "resume", cause: reset() });
      const engine = yield* makeEngine({
        getByName: () => {
          acquisitions += 1;
          return {
            resume: () =>
              Effect.suspend(() => {
                requests += 1;
                return Effect.fail(failure);
              }),
          };
        },
      });
      yield* engine.register(Run, () => Effect.void);
      const fiber = yield* engine.resume(Run, "original-execution").pipe(Effect.forkScoped);
      yield* TestClock.adjust(0);
      expect(requests).toBe(1);
      yield* Fiber.interrupt(fiber);
      yield* TestClock.adjust("2 minutes");
      const result = fiber.pollUnsafe() ?? Exit.void;
      expect(Exit.isFailure(result) && Cause.hasInterruptsOnly(result.cause)).toBe(true);
      expect(requests).toBe(1);
      expect(acquisitions).toBe(1);
    }),
  );

  it.effect("surfaces an encoded execution defect after one request", () =>
    Effect.gen(function* () {
      let requests = 0;
      const message = "Execution failed permanently";
      const engine = yield* makeEngine({
        getByName: () => ({
          resume: () =>
            Effect.sync(() => {
              requests += 1;
              return { "alchemy/Workers/DurableObjectEngine/Defect": message };
            }),
        }),
      });
      yield* engine.register(Run, () => Effect.void);
      const fiber = yield* engine.resume(Run, "original-execution").pipe(Effect.forkScoped);
      yield* TestClock.adjust("2 minutes");
      const cause = failureCause(fiber.pollUnsafe());
      expect(Cause.hasDies(cause)).toBe(true);
      expect(Cause.squash(cause)).toMatchObject({ message });
      expect(requests).toBe(1);
    }),
  );
});

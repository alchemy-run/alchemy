import * as DBOS from "@alchemy.run/dbos";
import * as Docker from "@alchemy.run/docker";
import { describe, expect, layer } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as Core from "@alchemy.run/test/Core";
import { DBOS as SDK } from "@dbos-inc/dbos-sdk";
import * as Workflows from "alchemy/Workflows";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import type * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import { Activity, DurableClock, DurableDeferred, Workflow } from "effect/workflow";
import { acquireRegistry, postgres } from "./fixtures/host.ts";

class Declined extends Schema.TaggedError<Declined>()("Declined", { id: Schema.String }) {}
class Price extends Context.Service<Price, number>()("Price") {}

const Charge = Workflow.make("Charge", {
  payload: { id: Schema.String, amount: Schema.Number },
  success: Schema.Number,
  error: Declined,
  idempotencyKey: ({ id }) => id,
}).annotate(Workflow.CaptureDefects, false);

const Checkout = Workflow.make("Checkout", {
  payload: { id: Schema.String },
  success: Schema.Number,
  error: Declined,
  idempotencyKey: ({ id }) => id,
});

const Tick = Workflow.make("Tick", {
  payload: { scheduledAt: Schema.DateFromString, context: Schema.String },
  idempotencyKey: ({ scheduledAt }) => scheduledAt.toISOString(),
});

const Approval = DurableDeferred.make("Approval", { success: Schema.String });
const Review = Workflow.make("Review", {
  payload: { id: Schema.String },
  success: Schema.String,
  idempotencyKey: ({ id }) => id,
});

const Ready = DBOS.Event("ready", Schema.Boolean);
const Parent = Workflow.make("Parent", {
  payload: { id: Schema.String },
  success: Schema.String,
  idempotencyKey: ({ id }) => id,
});

const Retry = Workflow.make("Retry", {
  payload: { id: Schema.String },
  error: Declined,
  idempotencyKey: ({ id }) => id,
}).annotate(Workflow.SuspendOnFailure, true);

const options = { providers: Docker.providers() };
const { beforeAll, afterAll } = Test.make(options);
const stack = Core.scratchStack(options, "DBOSNative", import.meta.url);
let url: Redacted.Redacted<string>;

const setup = Effect.gen(function* () {
  const app = { name: "native", systemDatabaseUrl: url };
  let attempts = 0;
  const events: string[] = [];
  const ticks: Array<[Date, string]> = [];
  const Live = Layer.mergeAll(
    Workflows.layer(Charge, ({ id, amount }) =>
      Activity.make({
        name: "Capture",
        success: Schema.Number,
        error: Declined,
        execute: Effect.gen(function* () {
          if (amount < 0) return yield* new Declined({ id });
          if (++attempts === 1) return yield* Effect.die(new Error("try again"));
          return amount * (yield* Price);
        }),
      }).annotate(DBOS.Workflows.ActivityStepConfig, {
        retriesAllowed: true,
        maxAttempts: 2,
        intervalSeconds: 0,
      }),
    ),
    Workflows.layer(
      Checkout,
      Effect.fn(function* ({ id }) {
        yield* DurableClock.sleep({ name: "pause", duration: "1 millis" });
        return yield* Charge.execute({ id, amount: 6 });
      }),
    ),
    Workflows.layer(Tick, ({ scheduledAt, context }) =>
      Activity.make({
        name: "Record",
        execute: Effect.sync(() => {
          ticks.push([scheduledAt, context]);
        }),
      }),
    ),
    Workflows.layer(
      Review,
      Effect.fn(function* () {
        const [by] = yield* Effect.all(
          [
            DurableDeferred.await(Approval),
            DurableClock.sleep({ name: "check", duration: "100 millis" }).pipe(
              Effect.andThen(Ready.set(true)),
              Effect.orDie,
            ),
          ],
          { concurrency: "unbounded" },
        );
        return by;
      }),
    ),
    Workflows.layer(Parent, ({ id }) => Review.execute({ id })),
    Workflows.layer(
      Retry,
      Effect.fn(function* ({ id }) {
        yield* Activity.make({
          name: "reserve",
          execute: Effect.sync(() => {
            events.push("reserve");
          }),
        }).pipe(
          Retry.withCompensation(() =>
            Effect.sync(() => {
              events.push("release");
            }),
          ),
        );
        events.push("attempt");
        if (events.filter((event) => event === "attempt").length === 1) {
          yield* Ready.set(true).pipe(Effect.orDie);
          return yield* new Declined({ id });
        }
      }),
    ),
  ).pipe(Layer.provideMerge(DBOS.Workflows.NativeEngine), Layer.provide(Layer.succeed(Price, 7)));
  const services = yield* Layer.build(Live);
  yield* DBOS.launch(app, { applicationVersion: "test", logLevel: "error", deregister: true });
  const client = yield* DBOS.makeClient(app);
  const remote = yield* Layer.build(
    DBOS.Workflows.layerRemoteEngine({ queueName: "jobs" }, Charge, Review),
  ).pipe(Effect.provideService(DBOS.Client, client));
  return {
    client,
    charge: yield* Effect.provideContext(Workflows.RunWorkflow(Charge), services),
    checkout: yield* Effect.provideContext(Workflows.RunWorkflow(Checkout), services),
    parent: yield* Effect.provideContext(Workflows.RunWorkflow(Parent), services),
    retry: yield* Effect.provideContext(Workflows.RunWorkflow(Retry), services),
    resume: (id: string) => Effect.provideContext(Retry.resume(id), services),
    events,
    review: yield* Effect.provideContext(Workflows.RunWorkflow(Review), services),
    reader: yield* Effect.provideContext(Workflows.RunWorkflow(Charge), remote),
    reviewer: yield* Effect.provideContext(Workflows.RunWorkflow(Review), remote),
    ticks,
    attempts: () => attempts,
  };
});

class Worker extends Context.Service<Worker, Effect.Success<typeof setup>>()("DBOSNative") {}

describe.sequential(
  "Native DBOS workflows",
  { tags: ["provider:dbos", "provider:docker", "local"] },
  () => {
    beforeAll(
      Effect.gen(function* () {
        yield* acquireRegistry;
        url = yield* postgres(stack);
      }),
      { timeout: 120_000 },
    );
    afterAll.skipIf(!!process.env.NO_DESTROY)(stack.destroy(), { timeout: 120_000 });

    layer(Layer.effect(Worker, setup), { excludeTestServices: true })((it) => {
      it.effect(
        "uses worker services, retries a step and reuses the child's business key",
        () =>
          Effect.gen(function* () {
            const { checkout, charge, attempts } = yield* Worker;
            const parent = yield* checkout.start({ id: "order" });
            expect(yield* parent.result).toBe(42);
            const duplicate = yield* charge.start({ id: "order", amount: 99 });
            expect(yield* duplicate.result).toBe(42);
            expect(attempts()).toBe(2);
            const steps = yield* Effect.promise(() => SDK.listWorkflowSteps(parent.executionId));
            expect(steps?.some((step) => step.childWorkflowID === duplicate.executionId)).toBe(
              true,
            );
          }),
        30_000,
      );

      it.effect(
        "records ERROR and reconstructs the declared failure for a separate reader",
        () =>
          Effect.gen(function* () {
            const { charge, client, reader } = yield* Worker;
            const run = yield* charge.start({ id: "refused", amount: -1 });
            const error = yield* Effect.flip(run.result);
            expect(error).toBeInstanceOf(Declined);
            const record = yield* Effect.promise(() => client.getWorkflow(run.executionId));
            expect(record?.status).toBe("ERROR");
            const restored = yield* Effect.flip(reader.get(run.executionId).result);
            expect(restored).toBeInstanceOf(Declined);
            expect(restored).toMatchObject({ id: "refused" });
          }),
        30_000,
      );

      it.effect(
        "signals and interrupts a native run through the producer engine",
        () =>
          Effect.gen(function* () {
            const { review, reviewer } = yield* Worker;
            const first = yield* review.start({ id: "first" });
            // The timer must still fire when the signal wait was registered first.
            expect(yield* Ready.get(first.executionId, { timeoutSeconds: 5 })).toEqual(
              Option.some(true),
            );
            yield* reviewer.get(first.executionId).signal(Approval, "agent");
            expect(yield* first.result).toBe("agent");
            const second = yield* review.start({ id: "second" });
            yield* reviewer.get(second.executionId).interrupt;
            yield* Effect.exit(second.result);
            expect(yield* second.status).toEqual({ _tag: "Interrupted" });
          }),
        30_000,
      );

      it.effect(
        "interrupts a parent waiting for a child and propagates the interrupt",
        () =>
          Effect.gen(function* () {
            const { parent, review } = yield* Worker;
            const payload = { id: "parent" };
            const run = yield* parent.start(payload);
            const child = review.get(yield* Review.executionId(payload));
            expect(yield* Ready.get(child.executionId, { timeoutSeconds: 5 })).toEqual(
              Option.some(true),
            );
            yield* run.interrupt;
            yield* Effect.exit(run.result);
            yield* Effect.exit(child.result);
            expect(yield* run.status).toEqual({ _tag: "Interrupted" });
            expect(yield* child.status).toEqual({ _tag: "Interrupted" });
          }),
        30_000,
      );

      it.effect(
        "resumes a handler failure without repeating a completed activity",
        () =>
          Effect.gen(function* () {
            const { retry, resume, events } = yield* Worker;
            const run = yield* retry.start({ id: "failed-handler" });
            expect(yield* Ready.get(run.executionId, { timeoutSeconds: 5 })).toEqual(
              Option.some(true),
            );
            yield* resume(run.executionId);
            yield* run.result;
            expect(events).toEqual(["reserve", "attempt", "attempt"]);
          }),
        30_000,
      );

      it.effect(
        "passes the scheduled date and context from the DBOS scheduler",
        () =>
          Effect.gen(function* () {
            const { client, ticks } = yield* Worker;
            yield* Effect.promise(() =>
              client.createSchedule({
                scheduleName: "nightly",
                workflowName: Tick._tag,
                context: "local",
                schedule: "0 0 1 1 *",
              }),
            );
            const run = yield* Effect.promise(() => client.triggerSchedule("nightly"));
            yield* Effect.promise(() => run.getResult());
            expect(ticks).toEqual([[expect.any(Date), "local"]]);
          }),
        30_000,
      );
    });
  },
);

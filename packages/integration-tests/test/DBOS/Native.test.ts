import * as DBOS from "@alchemy.run/dbos";
import * as Docker from "@alchemy.run/docker";
import { describe, expect, layer } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as Core from "@alchemy.run/test/Core";
import { DBOS as SDK } from "@dbos-inc/dbos-sdk";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import type * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import { acquireRegistry, postgres } from "./fixtures/host.ts";

class Declined extends Schema.TaggedError<Declined>()("Declined", { id: Schema.String }) {}
class Price extends Context.Service<Price, number>()("Price") {}

const Charge = DBOS.Workflow("Charge", {
  payload: Schema.Struct({ id: Schema.String, amount: Schema.Number }),
  success: Schema.Number,
  error: Declined,
  idempotencyKey: ({ id }) => id,
});
const Checkout = DBOS.Workflow("Checkout", {
  payload: Schema.String,
  success: Schema.Number,
  error: Declined,
});

const options = { providers: Docker.providers() };
const { beforeAll, afterAll } = Test.make(options);
const stack = Core.scratchStack(options, "DBOSNative", import.meta.url);
let url: Redacted.Redacted<string>;

const setup = Effect.gen(function* () {
  const app = { name: "native", systemDatabaseUrl: url };
  let attempts = 0;
  const charge = yield* Charge.register(({ id, amount }) =>
    DBOS.step(
      "Capture",
      Effect.gen(function* () {
        if (amount < 0) return yield* Effect.fail(new Declined({ id }));
        if (++attempts === 1) return yield* Effect.die(new Error("try again"));
        return amount * (yield* Price);
      }),
      {
        success: Schema.Number,
        error: Declined,
        retriesAllowed: true,
        maxAttempts: 2,
        intervalSeconds: 0,
        shouldRetry: () => amount >= 0,
      },
    ),
  ).pipe(Effect.provideService(Price, 7));
  const checkout = yield* Checkout.register(
    Effect.fn(function* (id) {
      const child = yield* charge.start({ id, amount: 6 });
      yield* DBOS.sleep("1 millis");
      return yield* child.result;
    }),
  );
  const fanOut = yield* DBOS.Workflow("FanOut", {
    payload: Schema.String,
    success: Schema.Array(Schema.String),
  }).register(
    Effect.fn(function* (value) {
      const first = yield* DBOS.reserveStep;
      const second = yield* DBOS.reserveStep;
      return yield* Effect.all(
        [
          DBOS.step("B", Effect.succeed(value + "b"), { reservation: second }),
          DBOS.step("A", Effect.succeed(value + "a"), { reservation: first }),
        ],
        { concurrency: 2 },
      );
    }),
  );
  const ticks: Array<[Date, string]> = [];
  yield* DBOS.scheduledWorkflow("Tick", Schema.String, (date, key) =>
    DBOS.step(
      "Record",
      Effect.sync(() => {
        ticks.push([date, key]);
      }),
    ),
  );
  yield* DBOS.launch(app, { applicationVersion: "test", logLevel: "error", deregister: true });
  const client = yield* DBOS.makeClient(app);
  return { client, charge, checkout, fanOut, ticks, attempts: () => attempts };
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

    layer(Layer.effect(Worker, setup), {
      excludeTestServices: true,
    })((it) => {
      it.effect(
        "uses worker services, retries a step and reuses the child's business key",
        () =>
          Effect.gen(function* () {
            const { checkout, charge, attempts } = yield* Worker;
            const parent = yield* checkout.start("order");
            expect(yield* parent.result).toBe(42);
            const duplicate = yield* charge.start({ id: "order", amount: 99 });
            expect(yield* duplicate.result).toBe(42);
            expect(attempts()).toBe(2);
            const steps = yield* Effect.promise(() => SDK.listWorkflowSteps(parent.workflowID));
            expect(steps?.some((step) => step.childWorkflowID === duplicate.workflowID)).toBe(true);
          }),
        30_000,
      );

      it.effect(
        "records ERROR and reconstructs the declared failure for a separate reader",
        () =>
          Effect.gen(function* () {
            const { charge, client } = yield* Worker;
            const run = yield* charge.start({ id: "refused", amount: -1 });
            const error = yield* Effect.flip(run.result);
            expect(error).toBeInstanceOf(Declined);
            expect((yield* run.status)?.status).toBe("ERROR");
            const remote = yield* DBOS.getRun(Charge, run.workflowID).pipe(
              Effect.provideService(DBOS.Client, client),
            );
            const restored = yield* Effect.flip(remote.result);
            expect(restored).toBeInstanceOf(Declined);
            expect(restored).toMatchObject({ id: "refused" });
          }),
        30_000,
      );

      it.effect(
        "reserves stable step IDs independently of invocation order",
        () =>
          Effect.gen(function* () {
            const { fanOut } = yield* Worker;
            const run = yield* fanOut.start("test");
            expect(yield* run.result).toEqual(["testb", "testa"]);
            const steps = yield* Effect.promise(() => SDK.listWorkflowSteps(run.workflowID));
            expect(steps?.map((step) => step.name)).toEqual(["A", "B"]);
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
                workflowName: "Tick",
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

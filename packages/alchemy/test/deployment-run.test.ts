import { describe, expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Alchemy from "@/index.ts";
import { Stack } from "@/Stack";
import {
  InMemoryService,
  State,
  StateStoreError,
  type DeploymentRun,
  type ResourceState,
  type StateService,
} from "@/State";
import { pullRequestRun, runMethods } from "./State/DeploymentRun.fixture.ts";
import { inDev, TestLayers, TestResource, TestResourceHooks } from "./test.resources.ts";

const { test } = Test.make({ providers: TestLayers() });

// A stack that returns no output has a record too.
const program = Effect.asVoid(TestResource("A", { string: "test-string" }));

describe("the deployment run of a stage", { tags: ["unit", "local"] }, () => {
  test.provider("is written by a full successful deploy only, and a destroy removes it", (stack) =>
    Effect.gen(function* () {
      const { getDeploymentRun, setDeploymentRun } = runMethods(yield* yield* State);
      const stk = yield* Stack;
      const stage = { stack: stk.name, stage: stk.stage };

      // A deploy that leaves nothing in the stage writes none.
      yield* stack.deploy(Effect.void);
      expect(yield* getDeploymentRun(stage)).toBeUndefined();

      // The record of an earlier deploy, which the next two deploys must keep.
      yield* setDeploymentRun({ ...stage, value: pullRequestRun });

      yield* stack.deploy(program, { include: ["A"] });
      expect(yield* getDeploymentRun(stage)).toEqual(pullRequestRun);

      const failed = yield* stack.deploy(program.pipe(Effect.andThen(TestResource("B", {})))).pipe(
        Effect.provideService(TestResourceHooks, {
          create: (id) =>
            id === "B" ? Effect.fail(new Error("B cannot be created")) : Effect.void,
        }),
        Effect.exit,
      );
      expect(Exit.isFailure(failed)).toBe(true);
      expect(yield* getDeploymentRun(stage)).toEqual(pullRequestRun);

      yield* stack.deploy(program);
      const run = yield* getDeploymentRun(stage);
      expect(run?.version).toBe(1);
      expect(run?.recordedAt).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
      expect(run?.recordedAt).not.toBe(pullRequestRun.recordedAt);
      expect(run).toHaveProperty("ci");

      yield* stack.destroy();
      expect(yield* getDeploymentRun(stage)).toBeUndefined();
    }),
  );

  test.provider("is not written by `alchemy dev`", (stack) =>
    Effect.gen(function* () {
      const { getDeploymentRun } = runMethods(yield* yield* State);
      const stk = yield* Stack;

      yield* inDev(stack.deploy(program));
      expect(yield* getDeploymentRun({ stack: stk.name, stage: stk.stage })).toBeUndefined();

      yield* stack.destroy();
    }),
  );
});

// The same through the real `deploy`/`destroy` entry points, on in-memory stores.

/** A stack with an output, on an in-memory store that `change` alters. */
const stackOn = (name: string, change: (service: StateService) => StateService) => {
  const store: Record<string, Record<string, Record<string, ResourceState>>> = {};
  const outputs: Record<string, Record<string, unknown>> = {};
  const runs: Record<string, Record<string, DeploymentRun>> = {};
  const state = Layer.succeed(State, Effect.map(InMemoryService(store, outputs, runs), change));
  return {
    harness: Test.make({ providers: TestLayers(), state }),
    stack: Alchemy.Stack(
      name,
      { providers: TestLayers(), state },
      Effect.gen(function* () {
        const A = yield* TestResource("A", { string: "test-string" });
        return { url: A.string, stage: yield* Alchemy.Stage };
      }),
    ),
    outputs: (stage: string) => outputs[name]?.[stage],
    runs: (stage: string) => runs[name]?.[stage],
  };
};

const whole = stackOn("DeploymentRunStack", (service) => service);

whole.harness.test(
  "the deployment run is kept apart from the output, and a destroy removes it",
  Effect.gen(function* () {
    const { stage } = yield* whole.harness.deploy(whole.stack);
    expect(whole.runs(stage)?.version).toBe(1);
    expect(whole.outputs(stage)).toEqual({ url: "test-string", stage });

    yield* whole.harness.destroy(whole.stack);
    expect(whole.runs(stage)).toBeUndefined();
  }),
  { tags: ["unit", "local"] },
);

const failing = stackOn("DeploymentRunWriteFails", (service) => ({
  ...service,
  setDeploymentRun: () => Effect.fail(new StateStoreError({ message: "the record is read-only" })),
}));

failing.harness.test(
  "a record that cannot be written fails no deploy, and the output is stored",
  Effect.gen(function* () {
    const { stage } = yield* failing.harness.deploy(failing.stack);
    expect(failing.outputs(stage)).toEqual({ url: "test-string", stage });
    expect(failing.runs(stage)).toBeUndefined();
  }),
  { tags: ["unit", "local"] },
);

const without = stackOn(
  "DeploymentRunNoMethods",
  ({ getDeploymentRun: _get, setDeploymentRun: _set, ...service }) => service,
);

without.harness.test(
  "a store without the record methods still deploys",
  Effect.gen(function* () {
    const { stage } = yield* without.harness.deploy(without.stack);
    expect(without.outputs(stage)).toEqual({ url: "test-string", stage });
    expect(without.runs(stage)).toBeUndefined();
  }),
  { tags: ["unit", "local"] },
);

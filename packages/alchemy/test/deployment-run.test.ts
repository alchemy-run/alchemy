import { describe, expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Alchemy from "@/index.ts";
import { Stack } from "@/Stack";
import { InMemoryService, State, type DeploymentRun, type ResourceState } from "@/State";
import { runMethods } from "./State/DeploymentRun.fixture.ts";
import { TestLayers, TestResource } from "./test.resources.ts";

const { test } = Test.make({ providers: TestLayers() });

describe("the deployment run of a stage", { tags: ["unit", "local"] }, () => {
  test.provider("is written by a full deploy, not by a deploy of selected resources", (stack) =>
    Effect.gen(function* () {
      const { getDeploymentRun } = runMethods(yield* yield* State);
      const stk = yield* Stack;
      const stage = { stack: stk.name, stage: stk.stage };
      // A stack that returns no output has a record too.
      const program = Effect.asVoid(TestResource("A", { string: "test-string" }));

      yield* stack.deploy(program, { include: ["A"] });
      expect(yield* getDeploymentRun(stage)).toBeUndefined();

      yield* stack.deploy(program);
      const run = yield* getDeploymentRun(stage);
      expect(run?.version).toBe(1);
      expect(run?.recordedAt).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
      expect(run).toHaveProperty("ci");

      yield* stack.destroy();
      expect(yield* getDeploymentRun(stage)).toBeUndefined();
    }),
  );
});

// The same through the real `deploy`/`destroy` entry points, on the in-memory store.
const store: Record<string, Record<string, Record<string, ResourceState>>> = {};
const outputs: Record<string, Record<string, unknown>> = {};
const runs: Record<string, Record<string, DeploymentRun>> = {};
const stateLayer = Layer.succeed(State, InMemoryService(store, outputs, runs));

const harness = Test.make({ providers: TestLayers(), state: stateLayer });

const DeploymentRunStack = Alchemy.Stack(
  "DeploymentRunStack",
  { providers: TestLayers(), state: stateLayer },
  Effect.gen(function* () {
    const A = yield* TestResource("A", { string: "test-string" });
    return { url: A.string, stage: yield* Alchemy.Stage };
  }),
);

harness.test(
  "the deployment run is kept apart from the output, and a destroy removes it",
  Effect.gen(function* () {
    const { stage } = yield* harness.deploy(DeploymentRunStack);
    expect(runs.DeploymentRunStack?.[stage]?.version).toBe(1);
    expect(outputs.DeploymentRunStack?.[stage]).toEqual({ url: "test-string", stage });

    yield* harness.destroy(DeploymentRunStack);
    expect(runs.DeploymentRunStack?.[stage]).toBeUndefined();
  }),
  { tags: ["unit", "local"] },
);

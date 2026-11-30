import { describe, expect, it } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as Core from "@alchemy.run/test/Core";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import { AlchemyContext } from "@/AlchemyContext.ts";
import * as Alchemy from "@/index.ts";
import { Stage } from "@/Stage";
import { localState, State } from "@/State";
import { PlatformServices } from "@/Util/PlatformServices.ts";
import { TestLayers, TestResource } from "./test.resources.ts";

const { test } = Test.make({ providers: TestLayers() });

// `test.provider` scratch state must be DURABLE (disk-backed) when the
// adapter can namespace it by test file. A run killed while a provider
// delete is still in flight (the runner abandons teardown 10s after a test
// timeout) leaves its `deleting` rows behind; the next run's leading
// `stack.destroy()` must see those rows and resume the delete. With the old
// in-memory scratch store the rows died with the process, the next destroy
// planned "no changes", and the cloud resource was orphaned invisibly.
//
// Cross-process durability is exercised here as cross-INSTANCE durability:
// each `Core.scratchStack` call builds a fresh store handle, so a second
// instance only sees the first instance's rows if they were persisted.
describe("test.provider scratch state durability", { tags: ["unit", "local"] }, () => {
  const options = { providers: TestLayers() };
  const NAME = "durability-probe";
  const FILE = "test/scratch-state.test.ts";

  const listRows = (scratch: Core.ScratchStack, stackName: string) =>
    Effect.gen(function* () {
      const state = yield* yield* State;
      return yield* state.list({ stack: stackName, stage: scratch.stage });
    }).pipe(Effect.provide(scratch.state));

  test(
    "rows persist across scratch instances and a later destroy drains them",
    Effect.gen(function* () {
      // First "run": deploy a resource, then walk away without destroying —
      // the shape of a run whose teardown was abandoned.
      const run1 = Core.scratchStack(options, NAME, FILE);
      yield* run1.deploy(
        Effect.gen(function* () {
          yield* TestResource("A", { string: "v1" });
        }),
      );

      // Second "run": a fresh scratch instance for the same (file, test)
      // must see the persisted row...
      const run2 = Core.scratchStack(options, NAME, FILE);
      expect(run2.name).toEqual(run1.name);
      expect(yield* listRows(run2, run2.name)).toEqual(["A"]);

      // ...and its destroy must reclaim it.
      yield* run2.destroy();
      const run3 = Core.scratchStack(options, NAME, FILE);
      expect(yield* listRows(run3, run3.name)).toEqual([]);
    }),
  );

  test(
    "scratch stack names are namespaced by file",
    Effect.gen(function* () {
      // Test names repeat across files ("create and delete bucket with
      // default props" exists in several suites); the durable store must
      // never collide across files or one test's destroy would delete
      // another's live cloud resources.
      const a = Core.scratchStack(options, "same name", "test/A/One.test.ts");
      const b = Core.scratchStack(options, "same name", "test/B/One.test.ts");
      expect(a.name).not.toEqual(b.name);

      // Without a file (bun/vitest adapters), the store stays in-memory and
      // the name stays the bare test name — the pre-existing behavior.
      const bare = Core.scratchStack(options, "same name");
      expect(bare.name).toEqual("same-name");
    }),
  );

  test(
    "scratch stacks default to ALCHEMY_TEST_STAGE, then test_${USER}",
    Effect.sync(() => {
      // `--stage` sets ALCHEMY_TEST_STAGE for the whole run.
      const expected =
        process.env.ALCHEMY_TEST_STAGE ||
        `test_${process.env.USER || process.env.USERNAME || "unknown"}`;
      expect(Core.defaultStage()).toBe(expected);
      const scratch = Core.scratchStack(options, NAME, FILE);
      expect(scratch.stage).toBe(expected);
      const overridden = Core.scratchStack({ ...options, stage: "custom" }, NAME, FILE);
      expect(overridden.stage).toBe("custom");
    }),
  );
});

// `Test.make({ dotAlchemy })` moves the file's whole runtime directory: the
// harness's own store, the stores `deploy(Stack)` and `destroy(Stack)` build,
// and `test.provider` scratch state all write under it, and `.alchemy` under
// the cwd is never made.
//
// Each case is a harness of its own on a scoped temp directory, run from a
// fresh cwd. It runs the way the adapter runs a test (`Core.toEffect` at the
// top level) rather than inside this file's harness, whose `AlchemyContext`
// and built layers it would inherit.
describe("Test.make dotAlchemy", { tags: ["unit", "local"] }, () => {
  interface Harness {
    readonly options: { providers: ReturnType<typeof TestLayers>; dotAlchemy: string };
    readonly dotAlchemy: string;
    /** The directory local state keeps a stack's rows in, under `dotAlchemy`. */
    readonly stateDir: (stack: string) => string;
    readonly run: <A>(effect: Core.TestEffect<A>) => Effect.Effect<A, any>;
  }

  const dotAlchemyTest = (
    name: string,
    body: (harness: Harness) => Effect.Effect<void, any, FileSystem.FileSystem | Path.Path>,
  ) =>
    it.live(
      name,
      () =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const root = yield* fs.realPath(
            yield* fs.makeTempDirectoryScoped({ prefix: "alchemy-dot-alchemy-" }),
          );
          const cwd = path.join(root, "cwd");
          const dotAlchemy = path.join(root, "runtime");
          yield* fs.makeDirectory(cwd);
          const options = { providers: TestLayers(), dotAlchemy };

          yield* Effect.acquireUseRelease(
            Effect.sync(() => {
              const previous = process.cwd();
              process.chdir(cwd);
              return previous;
            }),
            () =>
              body({
                options,
                dotAlchemy,
                stateDir: (stack) => path.join(dotAlchemy, "state", stack),
                run: (effect) => Core.toEffect(effect, options),
              }),
            (previous) => Effect.sync(() => process.chdir(previous)),
          );

          expect(yield* fs.exists(path.join(cwd, ".alchemy"))).toBe(false);
        }).pipe(Effect.provide(PlatformServices)),
      // mutates process-global cwd
      { exclusive: true },
    );

  dotAlchemyTest("the harness's own store writes under dotAlchemy", ({ run, stateDir }) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      yield* run(
        Effect.gen(function* () {
          const state = yield* yield* State;
          yield* state.setOutput({ stack: "DotAlchemyStore", stage: "test", value: {} });
        }),
      );
      expect(yield* fs.exists(stateDir("DotAlchemyStore"))).toBe(true);
    }),
  );

  const DotAlchemyStack = Alchemy.Stack(
    "DotAlchemyStack",
    { providers: TestLayers(), state: localState() },
    Effect.gen(function* () {
      yield* TestResource("A", { string: "a" });
      return { stage: yield* Stage, dotAlchemy: (yield* AlchemyContext).dotAlchemy };
    }),
  );

  dotAlchemyTest(
    "deploy(Stack) and destroy(Stack) keep their state under dotAlchemy",
    ({ options, dotAlchemy, run, stateDir }) =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        // The harness's own store, so the rows it lists are the ones under
        // `dotAlchemy`.
        const rows = (stage: string) =>
          run(
            Effect.gen(function* () {
              const state = yield* yield* State;
              return yield* state.list({ stack: "DotAlchemyStack", stage });
            }),
          );

        // Each in a run of its own, as `beforeAll(deploy(Stack))` and
        // `afterAll(destroy(Stack))` are.
        const deployed = yield* run(Core.deploy(options, DotAlchemyStack));
        expect(deployed.dotAlchemy).toBe(dotAlchemy);
        expect(yield* fs.exists(stateDir("DotAlchemyStack"))).toBe(true);
        expect(yield* rows(deployed.stage)).toEqual(["A"]);

        yield* run(Core.destroy(options, DotAlchemyStack));
        expect(yield* rows(deployed.stage)).toEqual([]);
      }),
  );

  dotAlchemyTest("test.provider scratch state is kept under dotAlchemy", ({ options, stateDir }) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const scratch = Core.scratchStack(options, "dot-alchemy", "test/scratch-state.test.ts");
      // As the adapter runs a `test.provider` body.
      const run = <A>(effect: Effect.Effect<A, any, any>) =>
        Core.toEffect(Core.withProviders(effect, options, scratch.name), {
          ...options,
          state: scratch.state,
        });

      yield* run(
        scratch.deploy(
          Effect.gen(function* () {
            yield* TestResource("A", { string: "a" });
          }),
        ),
      );
      expect(yield* fs.exists(stateDir(scratch.name))).toBe(true);

      yield* run(scratch.destroy());
    }),
  );
});

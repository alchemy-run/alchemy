import { describe, expect, it } from "@alchemy.run/test";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schedule from "effect/Schedule";
import * as Stream from "effect/Stream";
import * as Bundle from "@/Bundle/Bundle";

/** The builds that may run at once, unless the environment says otherwise. */
const LIMIT = Number(process.env.ALCHEMY_BUNDLE_CONCURRENCY) || 4;
const NAMES = Array.from({ length: LIMIT + 2 }, (_, index) => `entry${index}`);

const waitUntil = (condition: () => boolean) =>
  Effect.sync(condition).pipe(
    Effect.repeat({ until: (met) => met, schedule: Schedule.spaced("20 millis") }),
    Effect.timeout("15 seconds"),
  );

/**
 * A project with one entry per name, which all import `shared.js`. Its builds
 * stop in their entry while the gate is closed, so the test can count them.
 */
const makeProject = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const root = yield* fs.makeTempDirectoryScoped({ prefix: "alchemy-watch-permits-" });
  /** How the last build of each entry since the last edit ended. */
  const results = new Map<string, Bundle.BundleWatchEvent["_tag"]>();
  const edit = (source: string) =>
    Effect.sync(() => results.clear()).pipe(
      Effect.andThen(fs.writeFileString(path.join(root, "shared.js"), source)),
    );
  yield* edit(`console.log("first");\n`);
  for (const name of NAMES) {
    yield* fs.writeFileString(path.join(root, `${name}.js`), `import "./shared.js";\n`);
  }

  let gate = Promise.withResolvers<void>();
  const building = new Set<string>();

  const openGate = Effect.sync(() => gate.resolve());

  const watch = (name: string) =>
    Bundle.watch({
      input: path.join(root, `${name}.js`),
      cwd: root,
      plugins: {
        name: "test:gate",
        transform: {
          filter: { id: new RegExp(`[\\\\/]${name}\\.js$`) },
          async handler() {
            building.add(name);
            await gate.promise;
            building.delete(name);
            return null;
          },
        },
      },
    }).pipe(
      Stream.runForEach((event) =>
        Effect.sync(() => {
          if (event._tag !== "Start") results.set(name, event._tag);
        }),
      ),
      Effect.forkScoped,
      // A watcher only closes once its build ends.
      Effect.tap(() => Effect.addFinalizer(() => openGate)),
    );

  return {
    edit,
    watch,
    closeGate: Effect.sync(() => {
      gate = Promise.withResolvers();
    }),
    openGate,
    /** Waits until as many builds run as may, and returns how many run after a while. */
    building: waitUntil(() => building.size >= LIMIT).pipe(
      Effect.andThen(Effect.sync(() => building.size).pipe(Effect.delay("500 millis"))),
    ),
    /**
     * Waits until the last build of every entry ended with `result`. An edit
     * can cause two builds, because the file is empty for a moment.
     */
    finish: (result: "Success" | "Error") =>
      waitUntil(() => NAMES.every((name) => results.get(name) === result)),
  };
});

describe("Bundle.watch build limit", { tags: ["unit", "local"] }, () => {
  it.live(
    "rebuilds are limited like first builds, also after failed ones",
    () =>
      Effect.gen(function* () {
        const project = yield* makeProject;
        yield* Effect.forEach(NAMES, project.watch);
        expect(yield* project.building).toBe(LIMIT);
        yield* project.openGate;
        yield* project.finish("Success");

        yield* project.closeGate;
        yield* project.edit(`console.log("second");\n`);
        expect(yield* project.building).toBe(LIMIT);
        yield* project.openGate;
        yield* project.finish("Success");

        yield* project.edit(`console.log(\n`);
        yield* project.finish("Error");

        yield* project.closeGate;
        yield* project.edit(`console.log("third");\n`);
        expect(yield* project.building).toBe(LIMIT);
        yield* project.openGate;
        yield* project.finish("Success");
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    // Every bundle of the process shares the limit.
    { exclusive: true, timeout: 60_000 },
  );

  it.live(
    "a watcher closed while it builds or waits to build gives its place back",
    () =>
      Effect.gen(function* () {
        const project = yield* makeProject;
        const watchers = yield* Effect.forEach(NAMES, project.watch);
        expect(yield* project.building).toBe(LIMIT);
        const closing = yield* Effect.forkScoped(Fiber.interruptAll(watchers));
        yield* project.openGate;
        yield* Fiber.join(closing);

        yield* project.closeGate;
        yield* Effect.forEach(NAMES, project.watch);
        expect(yield* project.building).toBe(LIMIT);
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    { exclusive: true, timeout: 60_000 },
  );
});

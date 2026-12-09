import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import type * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as Stream from "effect/Stream";
import { findBin } from "./cli.ts";

/** `rootDir` holds a `confect/` folder, but no `confect` CLI is installed. */
export class ConfectCliNotFound extends Data.TaggedError("ConfectCliNotFound")<{
  readonly message: string;
  readonly rootDir: string;
}> {}

/** `confect codegen` exited with an error. */
export class ConfectCodegenFailed extends Data.TaggedError("ConfectCodegenFailed")<{
  readonly message: string;
  readonly exitCode: number;
  readonly outputTail: string;
}> {}

/** A Confect module failed to load in the deploying process. */
export class ConfectModuleFailed extends Data.TaggedError("ConfectModuleFailed")<{
  readonly message: string;
  readonly module: string;
}> {}

/**
 * Confect's root dependencies files, in the order it builds them: every
 * function's first, then each function type's.
 */
const ROOT_DEPENDENCIES = [
  "dependencies.ts",
  "dependencies.query.ts",
  "dependencies.mutation.ts",
  "dependencies.action.ts",
  "dependencies.nodeAction.ts",
];

/** Folders under `confect/` that hold no function groups. */
const NOT_GROUPS = ["_generated/", "middleware/", "node_modules/"];

const TAIL = 4000;

/** The `confect/` folder of the app in `rootDir`, if it is a Confect app. */
export const confectDir = Effect.fn(function* (rootDir: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const dir = path.resolve(rootDir, "confect");
  const exists = yield* fs.exists(dir).pipe(Effect.orElseSucceed(() => false));
  return exists ? Option.some(dir) : Option.none<string>();
});

/** Run the app's own `confect codegen`, which writes `confect/_generated/` and `convex/`. */
export const runConfectCodegen = Effect.fn(function* (rootDir: string) {
  const path = yield* Path.Path;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const cli = yield* findBin(rootDir, "confect");
  if (Option.isNone(cli)) {
    return yield* new ConfectCliNotFound({
      rootDir,
      message: `${rootDir} has a confect/ folder, but no confect CLI is installed. Add @confect/cli to that project's dependencies and install them.`,
    });
  }
  const { exitCode, output } = yield* Effect.scoped(
    Effect.gen(function* () {
      const child = yield* spawner.spawn(
        ChildProcess.make(cli.value, ["codegen"], {
          cwd: path.resolve(rootDir),
          stdin: "ignore",
          stdout: "pipe",
          stderr: "pipe",
        }),
      );
      const [code, stdout, stderr] = yield* Effect.all(
        [
          child.exitCode,
          child.stdout.pipe(Stream.decodeText(), Stream.mkString),
          child.stderr.pipe(Stream.decodeText(), Stream.mkString),
        ],
        { concurrency: "unbounded" },
      );
      return { exitCode: Number(code), output: `${stdout}\n${stderr}` };
    }),
  );
  if (exitCode !== 0) {
    const outputTail = output.trim().slice(-TAIL);
    return yield* new ConfectCodegenFailed({
      exitCode,
      outputTail,
      message: `confect codegen failed with exit code ${exitCode}. Last output:\n${outputTail}`,
    });
  }
});

const importModule = (file: string) =>
  Effect.tryPromise({
    try: () => import(pathToFileURL(file).href) as Promise<{ default?: unknown }>,
    catch: (cause) =>
      new ConfectModuleFailed({
        module: file,
        message: `Could not load ${file}: ${String(cause)}`,
      }),
  });

interface DependencyModule {
  readonly layers: (group: unknown) => ReadonlyArray<Layer.Layer<never>>;
}

/** The app's dependency layers, as Confect builds them for its functions. */
export interface ConfectLayers {
  /** The root dependencies, every function's first. */
  readonly roots: ReadonlyArray<Layer.Layer<never>>;
  /** Each group's own dependency layers, in registration order. */
  readonly groups: ReadonlyArray<ReadonlyArray<Layer.Layer<never>>>;
}

/**
 * Load the dependency layers of the Confect app in `dir` without building
 * them. Reads the generated code, so run codegen first.
 */
export const confectLayers = Effect.fn(function* (dir: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;

  const roots: Array<Layer.Layer<never>> = [];
  for (const file of ROOT_DEPENDENCIES) {
    const absolute = path.join(dir, file);
    if (!(yield* fs.exists(absolute).pipe(Effect.orElseSucceed(() => false)))) continue;
    const module = yield* importModule(absolute);
    if (module.default !== undefined) roots.push(module.default as Layer.Layer<never>);
  }

  // The app's own copy of Confect reads the groups its modules made.
  const dependencyEntry = yield* Effect.try({
    try: () => createRequire(path.join(dir, "package.json")).resolve("@confect/server/Dependency"),
    catch: () =>
      new ConfectModuleFailed({
        module: "@confect/server/Dependency",
        message: `Could not find @confect/server from ${dir}. Add it to the app's dependencies and install them.`,
      }),
  });
  const Dependency = (yield* importModule(dependencyEntry)) as unknown as DependencyModule;

  const files = yield* fs.readDirectory(dir, { recursive: true });
  const impls = files
    .map((file) => file.split(path.sep).join("/"))
    .filter(
      (file) => /\.impl\.tsx?$/.test(file) && !NOT_GROUPS.some((folder) => file.startsWith(folder)),
    )
    .toSorted();
  const groups: Array<ReadonlyArray<Layer.Layer<never>>> = [];
  for (const file of impls) {
    const module = yield* importModule(path.join(dir, file));
    if (module.default === undefined) continue;
    groups.push(Dependency.layers(module.default));
  }
  return { roots, groups } satisfies ConfectLayers;
});

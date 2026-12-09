/**
 * Exploration, approach A: write the modules of {@link glueModules} into a
 * folder that Alchemy owns, as a whole Convex app (a `package.json` and a
 * `convex/` folder), and build the push request from it with the builder
 * that is byte-equal to `convex deploy`.
 */
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import { InvalidConvexProject } from "../bundle/errors.ts";
import { buildPushRequest } from "../bundle/pushRequest.ts";
import { resolveConvexPackage } from "../bundle/toolchain.ts";
import type { EntrySpec } from "./entry.ts";
import { glueModules } from "./glue.ts";

/** The parts of a hand-written app that a generated folder does not carry over. */
const UNSUPPORTED = ["convex", "convex.json"];

/**
 * The real path of `rootDir`. Fails when the folder has a hand-written
 * `convex/` folder or a `convex.json`: a generated app reads neither, and
 * nothing may be left out without a sign.
 */
export const refuseHandWritten = Effect.fn(function* (rootDir: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const real = yield* fs.realPath(path.resolve(rootDir));
  for (const name of UNSUPPORTED) {
    const found = path.join(real, name);
    if (yield* fs.exists(found)) {
      return yield* new InvalidConvexProject({
        path: found,
        message: `${found} exists, and \`main\` generates the functions folder. The generated folder does not read it. Remove it, or remove \`main\` to push the folder as it is.`,
      });
    }
  }
  return real;
});

/**
 * Writes the generated app for `spec` to `<rootDir>/.alchemy/convex/<name>/app`
 * and returns that folder. The folder is removed first, so it never holds a
 * module of an earlier deploy.
 */
export const writeGeneratedApp = Effect.fn(function* (input: {
  readonly spec: EntrySpec;
  /** The folder with the app's `package.json`. */
  readonly rootDir: string;
  /** A name for the folder, one for each `Convex.Functions`. */
  readonly name: string;
}) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const rootDir = yield* refuseHandWritten(input.rootDir);
  const appDir = path.join(rootDir, ".alchemy", "convex", input.name, "app");
  const functionsDir = path.join(appDir, "convex");
  const relative = (module: string) => {
    const from = path.dirname(path.join(functionsDir, module));
    const specifier = path.relative(from, input.spec.main).split(path.sep).join("/");
    return specifier.startsWith(".") ? specifier : `./${specifier}`;
  };
  const modules = yield* glueModules(input.spec, relative);
  const { version } = yield* resolveConvexPackage(rootDir);

  yield* fs.remove(appDir, { recursive: true, force: true });
  yield* fs.makeDirectory(functionsDir, { recursive: true });
  // `convex deploy` needs `convex` in the dependencies of the folder it runs in.
  yield* fs.writeFileString(
    path.join(appDir, "package.json"),
    `${JSON.stringify({ private: true, type: "module", dependencies: { convex: version } }, null, 2)}\n`,
  );
  for (const module of modules) {
    const file = path.join(functionsDir, `${module.module}.ts`);
    yield* fs.makeDirectory(path.dirname(file), { recursive: true });
    yield* fs.writeFileString(file, module.text);
  }
  return appDir;
});

/** The push request of the generated app for `spec`. */
export const folderPushRequest = (input: Parameters<typeof writeGeneratedApp>[0]) =>
  writeGeneratedApp(input).pipe(Effect.flatMap((appDir) => buildPushRequest({ appDir })));

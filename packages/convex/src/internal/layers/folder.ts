/**
 * Exploration, approach A: write the modules of {@link glueOf} into a
 * folder that Alchemy owns, as a whole Convex app (a `package.json` and a
 * `convex/` folder), and build the push request from it with the builder
 * that is byte-equal to `convex deploy`.
 */
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import { InvalidConvexProject } from "../bundle/errors.ts";
import { buildPushRequest } from "../bundle/pushRequest.ts";
import { cliRulesOf, resolveConvexPackage } from "../bundle/toolchain.ts";
import { type AppSpec, glueOf, type NodeOptions } from "./modules.ts";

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

export interface GeneratedAppInput {
  /** The folder with the app's `package.json`. */
  readonly rootDir: string;
  /** A name for the folder, one for each `Convex.Functions`. */
  readonly name: string;
}

/**
 * Writes `files` as a whole Convex app to `<rootDir>/.alchemy/convex/<name>/app`
 * and returns that folder: a `package.json` that lists `convex`, and each
 * file below `convex/`. `files` gets the functions folder, so a text can
 * import the app's code by a relative path. The app folder is removed first,
 * so it never holds a module of an earlier deploy.
 */
export const writeGeneratedFiles = Effect.fn(function* <E, R>(
  input: GeneratedAppInput,
  files: (
    functionsDir: string,
    path: Path.Path,
  ) => Effect.Effect<Readonly<Record<string, string>>, E, R>,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const rootDir = yield* refuseHandWritten(input.rootDir);
  const appDir = path.join(rootDir, ".alchemy", "convex", input.name, "app");
  const functionsDir = path.join(appDir, "convex");
  const texts = yield* files(functionsDir, path);
  const { version } = yield* resolveConvexPackage(rootDir);

  yield* fs.remove(appDir, { recursive: true, force: true });
  yield* fs.makeDirectory(functionsDir, { recursive: true });
  // `convex deploy` needs `convex` in the dependencies of the folder it runs in.
  yield* fs.writeFileString(
    path.join(appDir, "package.json"),
    `${JSON.stringify({ private: true, type: "module", dependencies: { convex: version } }, null, 2)}\n`,
  );
  for (const [name, text] of Object.entries(texts)) {
    const file = path.resolve(functionsDir, name);
    if (path.isAbsolute(name) || !file.startsWith(`${functionsDir}${path.sep}`)) {
      return yield* new InvalidConvexProject({
        path: name,
        message: `The generated file "${name}" must be a path below the functions folder.`,
      });
    }
    yield* fs.makeDirectory(path.dirname(file), { recursive: true });
    yield* fs.writeFileString(file, text);
  }
  return appDir;
});

/**
 * Stops for an option of `node` that the app's `convex` version does not
 * know. Convex's own CLI of that version would leave it out of the request.
 */
export const checkNodeOptions = Effect.fn(function* (
  node: NodeOptions | undefined,
  convexVersion: string,
) {
  if (node?.defaultMemoryMb !== undefined && !cliRulesOf(convexVersion).nodeDefaultMemory) {
    return yield* new InvalidConvexProject({
      path: "node.defaultMemoryMb",
      message: `\`node.defaultMemoryMb\` needs convex 1.51.0 or later, and the app has convex ${convexVersion}. Raise the convex version of the app, or remove the option.`,
    });
  }
});

/** `convex.json` of the generated app: the options of `node` and `bundler`, in Convex's own form. */
const convexJson = (spec: AppSpec) => {
  if (!("modules" in spec) || (spec.node === undefined && spec.bundler === undefined)) {
    return undefined;
  }
  return { node: spec.node ?? {}, bundler: spec.bundler ?? {} };
};

/**
 * Writes the generated app for the declarations and the Layer of `spec`,
 * with a `convex.json` when the app has options of `node` or `bundler`.
 */
export const writeGeneratedApp = Effect.fn(function* (
  input: GeneratedAppInput & { readonly spec: AppSpec },
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const appDir = yield* writeGeneratedFiles(input, (functionsDir) => {
    const relative = (module: string, target: string) => {
      const from = path.dirname(path.join(functionsDir, module));
      const specifier = path.relative(from, target).split(path.sep).join("/");
      return specifier.startsWith(".") ? specifier : `./${specifier}`;
    };
    return glueOf(input.spec, relative).pipe(
      Effect.map((modules) =>
        Object.fromEntries(
          modules.map((module) => [
            `${module.module}.ts`,
            // Convex's bundler reads the runtime of a file from this line.
            module.node ? `"use node";\n\n${module.text}` : module.text,
          ]),
        ),
      ),
    );
  });
  const config = convexJson(input.spec);
  if (config !== undefined) {
    yield* fs.writeFileString(
      path.join(appDir, "convex.json"),
      `${JSON.stringify(config, null, 2)}\n`,
    );
  }
  return appDir;
});

/**
 * The default runtime throws on `import.meta`, and a module class names its
 * file with `main: import.meta.url`. Only a deploy reads it.
 */
export const WITHOUT_IMPORT_META_URL = { "import.meta.url": "undefined" };

/**
 * The push request of the generated app for `spec`. For module classes it is
 * not the request of `convex deploy`: that one keeps `import.meta.url`, and
 * the backend refuses it.
 */
export const folderPushRequest = Effect.fn(function* (
  input: Parameters<typeof writeGeneratedApp>[0],
) {
  const { spec } = input;
  if (!("modules" in spec)) {
    return yield* buildPushRequest({ appDir: yield* writeGeneratedApp(input) });
  }
  const rootDir = yield* refuseHandWritten(input.rootDir);
  yield* checkNodeOptions(spec.node, (yield* resolveConvexPackage(rootDir)).version);
  return yield* buildPushRequest({
    appDir: yield* writeGeneratedApp(input),
    isolateDefine: WITHOUT_IMPORT_META_URL,
    // The generated app has no dependencies of its own: the app's folder names them.
    externalPackagesFrom: rootDir,
  });
});

/**
 * Exploration, for an app whose modules come from another source than
 * Alchemy's declarations, such as a command catalog: the push request of the
 * app whose functions folder holds `files`, each a path below `convex/` and
 * its text. A component is a `convex.config.ts` among them, as in a
 * hand-written folder.
 */
export const filesPushRequest = (
  input: GeneratedAppInput & { readonly files: Readonly<Record<string, string>> },
) =>
  writeGeneratedFiles(input, () => Effect.succeed(input.files)).pipe(
    Effect.flatMap((appDir) => buildPushRequest({ appDir })),
  );

import { resolveConvexPackage } from "@alchemy.run/convex/internal/bundle/toolchain";
import { refuseHandWritten, checkNodeOptions } from "@alchemy.run/convex/internal/layers/folder";
import {
  type AppSpec,
  glueOf,
  localDefinitionPath,
} from "@alchemy.run/convex/internal/layers/modules";
/**
 * The generated folder: the modules of {@link glueOf} written into a folder
 * that Alchemy owns, as a whole Convex app (a `package.json`, a `convex.json`
 * and a `convex/` folder), and the push request built from it with the
 * bundler that follows `convex deploy`.
 */
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import { buildPushRequest } from "./pushRequest.ts";
interface GeneratedAppInput {
  readonly spec: AppSpec;
  /** The folder with the app's `package.json`. */
  readonly rootDir: string;
  /** A name for the folder, one for each `Convex.Functions`. */
  readonly name: string;
}
/**
 * Writes the app of `spec` to `<rootDir>/.alchemy/convex/<name>/app` and
 * returns that folder: a `package.json` that lists `convex`, a `convex.json`
 * when the app has options of `node` or `bundler`, each generated module
 * below `convex/`, and the modules of each component that the app defines
 * below `components/<name>/`. A module imports the file of its class by a
 * relative path.
 * The folder is removed first, so it never holds a module of an earlier
 * deploy.
 */
export const writeGeneratedApp = Effect.fn(function* (input: GeneratedAppInput) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const { spec } = input;
  const rootDir = yield* refuseHandWritten(input.rootDir);
  const appDir = path.join(rootDir, ".alchemy", "convex", input.name, "app");
  const functionsDir = path.join(appDir, "convex");
  /** The folder of the generated modules of the app, or of a component that the app defines. */
  const folderOf = (component?: string) =>
    component === undefined
      ? functionsDir
      : path.join(functionsDir, ...localDefinitionPath(component).split("/"));
  const glue = yield* glueOf(spec, {
    file: (module, target, component) => {
      const from = path.dirname(path.join(folderOf(component), module));
      const specifier = path.relative(from, target).split(path.sep).join("/");
      return specifier.startsWith(".") ? specifier : `./${specifier}`;
    },
    // Convex's bundler finds a component by the import of this file.
    definition: (component) => `${localDefinitionPath(component.name)}/convex.config`,
  });
  const { version } = yield* resolveConvexPackage(rootDir);

  yield* fs.remove(appDir, { recursive: true, force: true });
  yield* fs.makeDirectory(functionsDir, { recursive: true });
  // `convex deploy` needs `convex` in the dependencies of the folder it runs in.
  yield* fs.writeFileString(
    path.join(appDir, "package.json"),
    `${JSON.stringify({ private: true, type: "module", dependencies: { convex: version } }, null, 2)}\n`,
  );
  if (spec.node !== undefined || spec.bundler !== undefined) {
    // The options in Convex's own form.
    yield* fs.writeFileString(
      path.join(appDir, "convex.json"),
      `${JSON.stringify({ node: spec.node ?? {}, bundler: spec.bundler ?? {} }, null, 2)}\n`,
    );
  }
  const folders = [
    { dir: functionsDir, modules: glue.app },
    ...glue.components.map((component) => ({
      dir: folderOf(component.name),
      modules: component.modules,
    })),
  ];
  for (const { dir, modules } of folders) {
    for (const module of modules) {
      const file = path.join(dir, `${module.module}.ts`);
      yield* fs.makeDirectory(path.dirname(file), { recursive: true });
      // Convex's bundler reads the runtime of a file from the first line.
      yield* fs.writeFileString(file, module.node ? `"use node";\n\n${module.text}` : module.text);
    }
  }
  return appDir;
});

/**
 * The default runtime throws on `import.meta`, and a module class names its
 * file with `main: import.meta.url`. Only a deploy reads it.
 */
export const WITHOUT_IMPORT_META_URL = { "import.meta.url": "undefined" };

/**
 * The push request of the generated app for `spec`. It is not the request
 * that `convex deploy` builds from the folder: that one keeps
 * `import.meta.url`, and the backend refuses it.
 */
export const folderPushRequest = Effect.fn(function* (input: GeneratedAppInput) {
  const rootDir = yield* refuseHandWritten(input.rootDir);
  yield* checkNodeOptions(input.spec.node, (yield* resolveConvexPackage(rootDir)).version);
  return yield* buildPushRequest({
    appDir: yield* writeGeneratedApp(input),
    isolateDefine: WITHOUT_IMPORT_META_URL,
    // The generated app has no dependencies of its own: the app's folder names them.
    externalPackagesFrom: rootDir,
  });
});

// Ported from convex 1.48.0, src/cli/lib/components/definition/bundle.ts
// (componentGraph, bundleDefinitions, registerEsbuildReads) and directoryStructure.ts.
// These files are the same in convex 1.51.1.
import * as Effect from "effect/Effect";
import * as Base64Url from "effect/encoding/Base64Url";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import { InvalidConvexProject } from "./errors.ts";
import {
  type BuildOptions,
  type Esbuild,
  type OutputFile,
  type Plugin,
  runBuild,
} from "./esbuild.ts";
import { checkInputsUnchanged, type Module } from "./modules.ts";
import type { RunPromise } from "./plugins.ts";

/** A folder that holds an app or a component. All paths are absolute. */
export interface ComponentDirectory {
  readonly isRoot: boolean;
  readonly path: string;
  /** `convex.config.ts` or `convex.config.js` in `path`. The file is absent when `hasConfig` is false. */
  readonly definitionPath: string;
  readonly hasConfig: boolean;
}

/** An app or component definition without its schema and functions. */
export interface Definition {
  /** The folder of the component, relative to the app's functions folder, with `/`. Empty for the app. */
  readonly definitionPath: string;
  readonly definition: Module;
  /** The `definitionPath` of each component that this definition uses. */
  readonly dependencies: ReadonlyArray<string>;
}

export interface ComponentsInput {
  readonly esbuild: Esbuild;
  /** The folder that the CLI runs in. */
  readonly appDir: string;
  /** The app's functions folder. */
  readonly functionsDir: string;
}

const VIRTUAL_CONFIG_NAMESPACE = "convex-virtual-config";

/** The definition of an app that has no `convex.config` file. */
const VIRTUAL_CONFIG_CONTENTS = `import { defineApp } from "convex/server";\nconst app = defineApp();\nexport default app;`;

/**
 * Describes `directory` as a component folder, or says why it is not one. A
 * folder without a definition file is accepted: the app's functions folder
 * can be one.
 */
export const componentDirectory = Effect.fn(function* (directory: string, isRoot: boolean) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const typescript = path.join(directory, "convex.config.ts");
  const javascript = path.join(directory, "convex.config.js");
  const describe = (definitionPath: string, hasConfig: boolean) => {
    const component: ComponentDirectory = { isRoot, path: directory, definitionPath, hasConfig };
    return { component };
  };
  if (!(yield* fs.exists(directory))) return describe(typescript, false);
  if ((yield* fs.stat(directory)).type !== "Directory") return { error: "Not a directory" };
  const definitionPath = (yield* fs.exists(typescript)) ? typescript : javascript;
  if (!(yield* fs.exists(definitionPath))) return describe(definitionPath, false);
  if ((yield* fs.stat(definitionPath)).type !== "File") {
    return { error: `Component definition ${path.basename(definitionPath)} isn't a file` };
  }
  return describe(definitionPath, true);
});

/** The component folder of a definition file. Fails when the folder is not usable. */
const componentOfDefinition = Effect.fn(function* (input: ComponentsInput, definitionFile: string) {
  const path = yield* Path.Path;
  const directory = path.dirname(path.resolve(input.appDir, definitionFile));
  const result = yield* componentDirectory(directory, directory === input.functionsDir);
  if ("error" in result) {
    return yield* new InvalidConvexProject({
      path: directory,
      message: `Invalid component directory (${result.error}): ${directory}`,
    });
  }
  return result.component;
});

/** The component's identity in a push request: its folder relative to the app's functions folder. */
export const definitionPathOf = (
  path: Path.Path,
  root: ComponentDirectory,
  component: ComponentDirectory,
): string => path.relative(root.path, component.path).split(path.sep).join("/");

/** The entry point that esbuild gets for a definition: a relative path that starts with `./`. */
const qualifiedDefinitionPath = (path: Path.Path, appDir: string, directory: ComponentDirectory) =>
  `./${path.relative(appDir, directory.definitionPath).split(path.sep).join("/")}`;

/**
 * Handles the imports of other definition files. "discover" follows them, so
 * that esbuild's metafile shows which component uses which. "bundle" replaces
 * each one with the address that the server gives to that component.
 */
const componentPlugin = (options: {
  readonly mode: "discover" | "bundle";
  readonly input: ComponentsInput;
  readonly root: ComponentDirectory;
  readonly run: RunPromise;
  readonly path: Path.Path;
}): Plugin => {
  const { mode, input, root, run, path } = options;
  const components = new Map<string, ComponentDirectory>();
  return {
    name: `convex-${mode === "discover" ? "discover-components" : "bundle-components"}`,
    setup(build) {
      // A developer can import "convex.config", "convex.config.js" or "convex.config.ts".
      build.onResolve({ filter: /.*convex.config.*/ }, async (args) => {
        if (args.namespace !== "file" && args.namespace !== VIRTUAL_CONFIG_NAMESPACE) {
          return undefined;
        }
        if (args.kind === "entry-point") {
          components.set(args.path, await run(componentOfDefinition(input, args.path)));
          return undefined;
        }

        const extension = path.extname(args.path);
        const candidates = [args.path];
        if (extension === ".js") candidates.push(`${args.path.slice(0, -".js".length)}.ts`);
        if (extension !== ".js" && extension !== ".ts") {
          candidates.push(`${args.path}.js`, `${args.path}.ts`);
        }
        let resolvedPath: string | undefined;
        for (const candidate of candidates) {
          const result = await build.resolve(candidate, {
            kind: args.kind,
            resolveDir: args.resolveDir,
          });
          if (result.path !== "") {
            resolvedPath = result.path;
            break;
          }
        }
        if (resolvedPath === undefined) return undefined;

        let imported = components.get(resolvedPath);
        if (imported === undefined) {
          const result = await run(componentDirectory(path.dirname(resolvedPath), false));
          if ("error" in result) return undefined;
          imported = result.component;
          components.set(resolvedPath, imported);
        }
        if (mode === "discover") return { path: resolvedPath };
        const address = Base64Url.encode(definitionPathOf(path, root, imported));
        return { path: `./_componentDeps/${address}`, external: true };
      });
    },
  };
};

/** Gives esbuild the definition of an app that has no `convex.config` file. */
const virtualConfigPlugin = (entryPoint: string, root: ComponentDirectory): Plugin => ({
  name: "convex-virtual-config",
  setup(build) {
    const filter = new RegExp(`^${entryPoint.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`);
    build.onResolve({ filter }, (args) => ({
      path: args.path,
      namespace: VIRTUAL_CONFIG_NAMESPACE,
    }));
    build.onLoad({ filter, namespace: VIRTUAL_CONFIG_NAMESPACE }, () => ({
      contents: VIRTUAL_CONFIG_CONTENTS,
      resolveDir: root.path,
    }));
  },
});

/** The options that the discovery build and the definition build share. */
const definitionBuildOptions = (path: Path.Path, appDir: string) =>
  ({
    absWorkingDir: appDir,
    bundle: true,
    platform: "browser",
    format: "esm",
    target: "esnext",
    conditions: ["convex", "module"],
    // The server evaluates each definition as one file.
    splitting: false,
    write: false,
    // Each output file gets the absolute path of its input.
    outdir: path.parse(appDir).root,
    outbase: path.parse(appDir).root,
    minify: true,
    keepNames: true,
    metafile: true,
    logLevel: "silent",
  }) as const satisfies Partial<BuildOptions>;

/** A definition file is rewritten for the bundle, and the other inputs are not files on disk. */
const isRewrittenInput = (path: Path.Path) => (relPath: string) =>
  path.basename(relPath).includes("convex.config") ||
  relPath.includes("(disabled):") ||
  relPath.startsWith("wasm-binary:") ||
  relPath.startsWith("wasm-stub:");

export interface ComponentGraph {
  /** The app and its components, in esbuild's order. The app is the entry with `isRoot`. */
  readonly components: ReadonlyArray<ComponentDirectory>;
  /** Pairs of a definition and a component that it uses. */
  readonly uses: ReadonlyArray<readonly [ComponentDirectory, ComponentDirectory]>;
}

/** Finds the app's components, and the components of those, from the imports of the definition files. */
export const findComponents = Effect.fn(function* (
  input: ComponentsInput,
  root: ComponentDirectory,
) {
  if (!root.hasConfig) {
    const graph: ComponentGraph = { components: [root], uses: [] };
    return graph;
  }
  const path = yield* Path.Path;
  const run: RunPromise = Effect.runPromiseWith(
    yield* Effect.context<FileSystem.FileSystem | Path.Path>(),
  );
  const { inputs } = yield* runBuild(input.esbuild, {
    ...definitionBuildOptions(path, input.appDir),
    entryPoints: [qualifiedDefinitionPath(path, input.appDir, root)],
    plugins: [componentPlugin({ mode: "discover", input, root, run, path })],
    sourcemap: "external",
    sourcesContent: false,
  });
  yield* checkInputsUnchanged(input.appDir, inputs, isRewrittenInput(path));

  // The CLI takes every input with ".config." in its path as a definition file.
  const definitionFiles = Object.keys(inputs).filter((file) => file.includes(".config."));
  const byFile = new Map<string, ComponentDirectory>();
  for (const file of definitionFiles) {
    byFile.set(path.resolve(input.appDir, file), yield* componentOfDefinition(input, file));
  }
  const uses: Array<readonly [ComponentDirectory, ComponentDirectory]> = [];
  for (const file of definitionFiles) {
    const importer = byFile.get(path.resolve(input.appDir, file));
    if (importer === undefined) continue;
    for (const imported of inputs[file]?.imports ?? []) {
      if (!imported.path.includes(".config.")) continue;
      const importedFile = path.resolve(input.appDir, imported.path);
      const component = byFile.get(importedFile);
      if (component === undefined) {
        return yield* new InvalidConvexProject({
          path: importedFile,
          message: `The definition file ${file} imports ${importedFile}, which is not a component definition.`,
        });
      }
      uses.push([importer, component]);
    }
  }
  const byFolder = new Map([...byFile.values()].map((component) => [component.path, component]));
  const graph: ComponentGraph = { components: [...byFolder.values()], uses };
  return graph;
});

const dependenciesOf = (
  path: Path.Path,
  root: ComponentDirectory,
  graph: ComponentGraph,
  directory: ComponentDirectory,
) =>
  graph.uses
    .filter(([importer]) => importer.definitionPath === directory.definitionPath)
    .map(([, imported]) => definitionPathOf(path, root, imported));

/** Bundles the definition file of the app and of each component, each as one minified module. */
export const bundleDefinitions = Effect.fn(function* (
  input: ComponentsInput,
  root: ComponentDirectory,
  graph: ComponentGraph,
) {
  const path = yield* Path.Path;
  const run: RunPromise = Effect.runPromiseWith(
    yield* Effect.context<FileSystem.FileSystem | Path.Path>(),
  );
  const entryPoints = graph.components.map((directory) =>
    qualifiedDefinitionPath(path, input.appDir, directory),
  );
  const { outputFiles, inputs } = yield* runBuild(input.esbuild, {
    ...definitionBuildOptions(path, input.appDir),
    entryPoints,
    plugins: [
      componentPlugin({ mode: "bundle", input, root, run, path }),
      ...(root.hasConfig
        ? []
        : [virtualConfigPlugin(qualifiedDefinitionPath(path, input.appDir, root), root)]),
    ],
    sourcemap: true,
  });
  yield* checkInputsUnchanged(input.appDir, inputs, isRewrittenInput(path));

  const outputs = new Map<string, OutputFile>(outputFiles.map((file) => [file.path, file]));
  const definitions: Array<Definition> = [];
  for (const directory of graph.components) {
    const file = directory.definitionPath;
    const outputPath = `${file.slice(0, file.lastIndexOf("."))}.js`;
    const output = outputs.get(outputPath);
    if (output === undefined) {
      return yield* new InvalidConvexProject({
        path: file,
        message: `esbuild made no definition bundle for ${file}.`,
      });
    }
    // The CLI writes the keys in this order.
    definitions.push({
      definitionPath: definitionPathOf(path, root, directory),
      definition: {
        path: path.relative(directory.path, output.path),
        source: output.text,
        sourceMap: outputs.get(`${outputPath}.map`)?.text,
        environment: "isolate",
      },
      dependencies: dependenciesOf(path, root, graph, directory),
    });
  }
  const app = definitions.filter((definition) => definition.definitionPath === "");
  const [appDefinition] = app;
  if (appDefinition === undefined || app.length !== 1) {
    return yield* new InvalidConvexProject({
      path: root.path,
      message: `Found ${app.length} definitions for the app in ${root.path}, not 1.`,
    });
  }
  return {
    app: appDefinition,
    components: definitions.filter((definition) => definition.definitionPath !== ""),
  };
});

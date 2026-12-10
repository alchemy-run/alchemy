/**
 * Alchemy's bundler for an app without a `convex/` folder: the modules of
 * {@link glueOf} are bundled with rolldown as virtual modules, and the
 * output goes straight into a push request. No file of the app is written,
 * and the Convex CLI's bundler is not used, so the request is not the one
 * that `convex deploy` sends.
 */
import * as Bundle from "alchemy/Bundle/Bundle";
import * as Effect from "effect/Effect";
import * as Base64Url from "effect/encoding/Base64Url";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import type * as rolldown from "rolldown";
import type { Environment } from "../bundle/entryPoints.ts";
import { InvalidConvexProject } from "../bundle/errors.ts";
import type { Module } from "../bundle/modules.ts";
import type { ComponentDefinition, PushRequest } from "../bundle/pushRequest.ts";
import { resolveConvexPackage } from "../bundle/toolchain.ts";
import { checkNodeOptions, refuseHandWritten, WITHOUT_IMPORT_META_URL } from "./folder.ts";
import type { GlueModule } from "./glue.ts";
import { type AppSpec, folderOnly, glueOf, localDefinitionPath, sourceOf } from "./modules.ts";

const GLUE = "\0convex-glue:";
const ASYNC_HOOKS = "\0convex-async-hooks";
/** Where a definition imports the definition of a component that it uses, as in the bundle of the Convex CLI. */
const COMPONENT_DEPS = "./_componentDeps/";

/** The definition of an app without components, as the Convex CLI makes it. */
const APP_DEFINITION = `import { defineApp } from "convex/server";\nconst app = defineApp();\nexport default app;\n`;

/** The same text as the shim of the Convex CLI: the isolate has these as globals. */
const ASYNC_HOOKS_SHIM = `export const AsyncLocalStorage = globalThis.AsyncLocalStorage;
export const AsyncResource = globalThis.AsyncResource;
export default { AsyncLocalStorage, AsyncResource };
`;

/**
 * Serves the generated modules from memory. A bare import of a generated
 * module is resolved as if the module were a file in the app's folder.
 */
const gluePlugin = (
  texts: ReadonlyMap<string, string>,
  anchor: string,
  isolate: boolean,
): rolldown.Plugin => ({
  name: "convex:glue",
  async resolveId(source, importer) {
    if (source.startsWith(GLUE)) return source;
    // The server puts the definition of each component at this address.
    if (source.startsWith(COMPONENT_DEPS)) return { id: source, external: true };
    if (isolate && (source === "async_hooks" || source === "node:async_hooks")) return ASYNC_HOOKS;
    if (importer?.startsWith(GLUE) === true) {
      return await this.resolve(source, anchor, { skipSelf: true });
    }
    return null;
  },
  load(id) {
    if (id === ASYNC_HOOKS) return { code: ASYNC_HOOKS_SHIM, moduleType: "js" };
    if (!id.startsWith(GLUE)) return null;
    const code = texts.get(id.slice(GLUE.length));
    return code === undefined ? null : { code, moduleType: "ts" };
  },
});

const textOf = (content: string | Uint8Array) =>
  typeof content === "string" ? content : new TextDecoder().decode(content);

/** One rolldown build of generated modules for one environment. */
const bundle = Effect.fn(function* (input: {
  readonly rootDir: string;
  readonly outDir: string;
  /** Module name to text. */
  readonly texts: ReadonlyMap<string, string>;
  readonly environment: Environment;
  readonly pure: ReadonlyArray<string>;
  /** `bundler.includeSourcesContent`: the source maps hold the source text. */
  readonly sourcesContent: boolean;
}) {
  const path = yield* Path.Path;
  const isolate = input.environment === "isolate";
  const output = yield* Bundle.build(
    {
      input: Object.fromEntries([...input.texts.keys()].map((name) => [name, `${GLUE}${name}`])),
      cwd: input.rootDir,
      platform: isolate ? "browser" : "node",
      resolve: {
        conditionNames: ["convex", "module", isolate ? "browser" : "node", "default"],
      },
      plugins: [gluePlugin(input.texts, path.join(input.rootDir, "convex-glue.ts"), isolate)],
      transform: {
        define: {
          "process.env.NODE_ENV": '"production"',
          ...(isolate ? WITHOUT_IMPORT_META_URL : {}),
        },
      },
    },
    {
      format: "esm",
      dir: input.outDir,
      sourcemap: "hidden",
      // As the Convex CLI: no source text in the maps unless the app asks for
      // it, short names, and the code keeps its lines. Alchemy's default
      // (`dce-only`, with comments and source text) made a request five times
      // as large.
      sourcemapExcludeSources: !input.sourcesContent,
      minify: { compress: true, mangle: true, codegen: { removeWhitespace: false } },
      comments: { legal: true, annotation: false, jsdoc: false },
      entryFileNames: "[name].js",
      chunkFileNames: isolate ? "_deps/[hash].js" : "_deps/node/[hash].js",
      // Convex takes letters, digits, `_` and `.` in a module path. The
      // default hash also has `-`.
      hashCharacters: "hex",
      keepNames: true,
    },
    { pure: { packages: input.pure } },
  );
  const texts = new Map(output.files.map((file) => [file.path, textOf(file.content)]));
  const modules: Array<Module> = [];
  for (const [modulePath, source] of texts) {
    if (modulePath.endsWith(".map")) continue;
    const sourceMap = texts.get(`${modulePath}.map`);
    modules.push({
      path: modulePath,
      source,
      environment: input.environment,
      ...(sourceMap === undefined ? {} : { sourceMap }),
    });
  }
  return modules;
});

/** The push request for `spec`, bundled with rolldown. */
export const rolldownPushRequest = Effect.fn(function* (input: {
  readonly spec: AppSpec;
  /** The folder with the app's `package.json`. */
  readonly rootDir: string;
  /** A name for the folder that holds a copy of the output, one for each `Convex.Functions`. */
  readonly name: string;
  /**
   * More packages whose unused top-level calls the bundler may remove, by
   * name, such as the app's own package.
   */
  readonly pure?: ReadonlyArray<string>;
}) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const rootDir = yield* refuseHandWritten(input.rootDir);
  const { version } = yield* resolveConvexPackage(rootDir);
  const { spec } = input;
  // What only Convex's own bundler does is never left out without a sign.
  const needsFolder = folderOnly(spec);
  if (needsFolder.length > 0) {
    return yield* new InvalidConvexProject({
      path: needsFolder.join(", "),
      message: `Alchemy's bundler cannot push ${needsFolder.join(" and ")}: only Convex's bundler does that. Remove \`via: "rolldown"\`, and the push goes through a generated folder and Convex's bundler.`,
    });
  }
  yield* checkNodeOptions(spec.node, version);
  const glue = yield* glueOf(spec, {
    file: (_module, target) => target,
    definition: (component) =>
      `${COMPONENT_DEPS}${Base64Url.encode(localDefinitionPath(component.name))}`,
  });
  const source = sourceOf(spec);
  // A copy of what is pushed, to look at. The request is made from memory.
  const outDir = path.join(rootDir, ".alchemy", "convex", input.name, "rolldown");
  yield* fs.remove(outDir, { recursive: true, force: true });

  /** The modules that the server evaluates each as one file. */
  const ALONE = ["convex.config", "schema", "auth.config"];

  /**
   * The bundles of the generated modules of one folder: the one of the app,
   * or the one of a component. `folder` names their copy below `outDir`.
   */
  const built = Effect.fn(function* (folder: string, modules: ReadonlyArray<GlueModule>) {
    const part = (name: string, environment: Environment, texts: ReadonlyMap<string, string>) =>
      texts.size === 0
        ? Effect.succeed<ReadonlyArray<Module>>([])
        : bundle({
            rootDir,
            outDir: path.join(outDir, folder, name),
            texts,
            environment,
            pure: input.pure ?? [],
            sourcesContent: spec.bundler?.includeSourcesContent ?? false,
          });
    const textsOf = (keep: (module: GlueModule) => boolean) =>
      new Map(modules.filter(keep).map((module) => [module.module, module.text]));
    // The server evaluates the definition, the schema and the auth config each as one file.
    const single = Effect.fn(function* (name: string, texts: ReadonlyMap<string, string>) {
      const files = yield* part(name, "isolate", texts);
      if (files.length > 1) {
        return yield* new InvalidConvexProject({
          path: source,
          message: `The bundle of ${name} has ${files.length} files, and the server takes one. A dynamic import in the code of ${name} is not supported.`,
        });
      }
      return files[0];
    });
    // Without components the app has no `convex.config`, and gets the one that the Convex CLI makes.
    const config = textsOf((module) => module.module === "convex.config");
    const definition = yield* single(
      "definition",
      config.size === 0 ? new Map([["convex.config", APP_DEFINITION]]) : config,
    );
    if (definition === undefined) {
      return yield* new InvalidConvexProject({
        path: source,
        message: `rolldown made no bundle for the definition in ${folder}.`,
      });
    }
    return {
      definition,
      schema: yield* single(
        "schema",
        textsOf((module) => module.module === "schema"),
      ),
      auth: yield* single(
        "auth",
        textsOf((module) => module.module === "auth.config"),
      ),
      isolate: yield* part(
        "isolate",
        "isolate",
        textsOf((module) => !ALONE.includes(module.module) && !module.node),
      ),
      node: yield* part(
        "node",
        "node",
        textsOf((module) => module.node),
      ),
    };
  });

  const app = yield* built("app", glue.app);
  const componentDefinitions: Array<ComponentDefinition> = [];
  for (const component of glue.components) {
    const part = yield* built(path.join("components", component.name), component.modules);
    // The key order of Convex's own bundler.
    componentDefinitions.push({
      definitionPath: localDefinitionPath(component.name),
      definition: part.definition,
      dependencies: [],
      schema: part.schema ?? null,
      functions: part.isolate,
      udfServerVersion: version,
    });
  }

  const request: PushRequest = {
    dryRun: false,
    functions: "convex/",
    appDefinition: {
      definition: app.definition,
      dependencies: componentDefinitions.map((component) => component.definitionPath),
      schema: app.schema ?? null,
      // The order of Convex's own bundler: the auth config comes last.
      changedModules: [...app.isolate, ...app.node, ...(app.auth === undefined ? [] : [app.auth])],
      unchangedModuleHashes: [],
      udfServerVersion: version,
    },
    componentDefinitions,
    nodeDependencies: [],
    ...(spec.node?.nodeVersion === undefined ? {} : { nodeVersion: spec.node.nodeVersion }),
    ...(spec.node?.defaultMemoryMb === undefined
      ? {}
      : { nodeDefaultMemoryMb: spec.node.defaultMemoryMb }),
    forCodegen: false,
  };
  return request;
});

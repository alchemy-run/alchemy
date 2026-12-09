// Ported from convex 1.48.0, src/cli/lib/components.ts (startComponentsPushAndCodegen)
// and src/cli/lib/components/definition/bundle.ts (bundleImplementations),
// with `nodeDefaultMemoryMb` from 1.51.0.
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import {
  bundleDefinitions,
  componentDirectory,
  type ComponentDirectory,
  definitionPathOf,
  findComponents,
} from "./components.ts";
import { findEntryPoints } from "./entryPoints.ts";
import { InvalidConvexProject } from "./errors.ts";
import type { NodeDependency } from "./externalPackages.ts";
import { bundleAuthConfig, bundleModules, bundleSchema, type Module } from "./modules.ts";
import { readProjectConfig } from "./projectConfig.ts";
import { resolveToolchain, type Toolchain } from "./toolchain.ts";

export interface AppDefinition {
  readonly definition: Module;
  readonly dependencies: ReadonlyArray<string>;
  readonly schema: Module | null;
  readonly changedModules: ReadonlyArray<Module>;
  readonly unchangedModuleHashes: ReadonlyArray<never>;
  readonly udfServerVersion: string;
}

export interface ComponentDefinition {
  readonly definitionPath: string;
  readonly definition: Module;
  readonly dependencies: ReadonlyArray<string>;
  readonly schema: Module | null;
  readonly functions: ReadonlyArray<Module>;
  readonly udfServerVersion: string;
}

/**
 * The body of `POST /api/deploy2/start_push` without its `adminKey`. The
 * caller sends `{ adminKey, ...request }`: with the key first, the JSON text
 * is the text that the app's `convex deploy --push-all-modules` sends.
 */
export interface PushRequest {
  readonly dryRun: false;
  readonly functions: string;
  readonly appDefinition: AppDefinition;
  readonly componentDefinitions: ReadonlyArray<ComponentDefinition>;
  readonly nodeDependencies: ReadonlyArray<NodeDependency>;
  readonly nodeVersion?: string;
  /** From convex 1.51.0: `node.defaultMemoryMb` of `convex.json`. */
  readonly nodeDefaultMemoryMb?: number;
  readonly forCodegen: boolean;
}

export interface PushRequestInput {
  /** The folder with the app's `package.json` and `convex.json`: where `convex deploy` runs. */
  readonly appDir: string;
  /**
   * Exploration: esbuild `define` entries for the code of the default
   * runtime. With them the request is not the one that `convex deploy` builds.
   */
  readonly isolateDefine?: Readonly<Record<string, string>>;
  /**
   * Exploration: the folder whose `package.json` and `node_modules` name the
   * external packages of the Node.js bundle, for a generated app that has no
   * dependencies of its own.
   */
  readonly externalPackagesFrom?: string;
}

interface Implementation {
  readonly schema: Module | null;
  readonly functions: ReadonlyArray<Module>;
  readonly nodeDependencies: ReadonlyArray<NodeDependency>;
}

/** Bundles the schema and the functions of the app or of one component. */
const bundleImplementation = Effect.fn(function* (input: {
  readonly toolchain: Toolchain;
  readonly appDir: string;
  readonly directory: ComponentDirectory;
  readonly externalPackages: ReadonlyArray<string>;
  readonly includeSourcesContent: boolean;
  readonly isolateDefine: Readonly<Record<string, string>> | undefined;
  readonly externalPackagesFrom: string | undefined;
}) {
  const { esbuild } = input.toolchain;
  const { appDir, includeSourcesContent } = input;
  const dir = input.directory.path;
  const define = input.isolateDefine === undefined ? {} : { define: input.isolateDefine };
  const schema = yield* bundleSchema({ esbuild, appDir, dir, ...define });
  const entryPoints = yield* findEntryPoints(dir);
  const isolate = yield* bundleModules({
    esbuild,
    appDir,
    dir,
    entryPoints: entryPoints.isolate,
    environment: "isolate",
    includeSourcesContent,
    ...define,
  });
  const functions = [...isolate.modules];
  let nodeDependencies: ReadonlyArray<NodeDependency> = [];

  if (input.directory.isRoot) {
    const node = yield* bundleModules({
      esbuild,
      appDir,
      dir,
      entryPoints: entryPoints.node,
      environment: "node",
      externalPackages: input.externalPackages,
      externalByRealPath: input.toolchain.rules.externalByRealPath,
      includeSourcesContent,
      ...(input.externalPackagesFrom === undefined
        ? {}
        : { externalPackagesFrom: input.externalPackagesFrom }),
    });
    const auth = yield* bundleAuthConfig({ esbuild, appDir, dir });
    functions.push(...node.modules, ...(auth?.modules ?? []));
    nodeDependencies = node.nodeDependencies;
  } else if (entryPoints.node.length > 0) {
    return yield* new InvalidConvexProject({
      path: dir,
      message: `The "use node" directive is not supported in components. Remove it from the component at ${dir}.`,
    });
  }
  const implementation: Implementation = {
    schema: schema?.modules[0] ?? null,
    functions,
    nodeDependencies,
  };
  return implementation;
});

/**
 * Builds the code push request of the Convex app in `appDir`, as the app's
 * own `convex deploy --push-all-modules` builds it. Nothing is written and
 * no server is called. The `_generated` files of the app and of its
 * components must exist: this function does not generate code and does not
 * check types.
 */
export const buildPushRequest = Effect.fn(function* (input: PushRequestInput) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  // esbuild reports real paths, and the CLI compares them with paths below its working directory.
  const appDir = yield* fs.realPath(path.resolve(input.appDir));
  const toolchain = yield* resolveToolchain(appDir);
  const config = yield* readProjectConfig(appDir, toolchain.rules);
  const functionsDir = path.resolve(appDir, config.functions);
  if (!(yield* fs.exists(functionsDir))) {
    return yield* new InvalidConvexProject({
      path: functionsDir,
      message: `The functions folder ${functionsDir} does not exist. Set "functions" in convex.json, or pass the folder that holds the app's package.json.`,
    });
  }
  const components = { esbuild: toolchain.esbuild, appDir, functionsDir };

  const rootResult = yield* componentDirectory(functionsDir, true);
  if ("error" in rootResult) {
    return yield* new InvalidConvexProject({
      path: functionsDir,
      message: `Invalid functions directory (${rootResult.error}): ${functionsDir}`,
    });
  }
  const root = rootResult.component;
  const graph = yield* findComponents(components, root);
  const definitions = yield* bundleDefinitions(components, root, graph);

  const implement = (directory: ComponentDirectory) =>
    bundleImplementation({
      toolchain,
      appDir,
      directory,
      externalPackages: config.externalPackages,
      includeSourcesContent: config.includeSourcesContent,
      isolateDefine: input.isolateDefine,
      externalPackagesFrom: input.externalPackagesFrom,
    });
  const app = yield* implement(root);
  const implementations = new Map<string, Implementation>();
  for (const directory of graph.components) {
    if (directory.isRoot) continue;
    implementations.set(definitionPathOf(path, root, directory), yield* implement(directory));
  }

  // The CLI stamps its own version on the app and on every component.
  const udfServerVersion = toolchain.convexVersion;
  const componentDefinitions: Array<ComponentDefinition> = [];
  for (const definition of definitions.components) {
    const implementation = implementations.get(definition.definitionPath);
    if (implementation === undefined) {
      return yield* new InvalidConvexProject({
        path: definition.definitionPath,
        message: `The component ${definition.definitionPath} has a definition but no functions folder.`,
      });
    }
    componentDefinitions.push({
      ...definition,
      schema: implementation.schema,
      functions: implementation.functions,
      udfServerVersion,
    });
  }

  // The key order is the CLI's, so that the JSON text is equal.
  const request: PushRequest = {
    dryRun: false,
    functions: config.functions,
    appDefinition: {
      definition: definitions.app.definition,
      dependencies: definitions.app.dependencies,
      schema: app.schema,
      changedModules: app.functions,
      unchangedModuleHashes: [],
      udfServerVersion,
    },
    componentDefinitions,
    nodeDependencies: app.nodeDependencies,
    ...(config.nodeVersion === undefined ? {} : { nodeVersion: config.nodeVersion }),
    ...(config.nodeDefaultMemoryMb === undefined
      ? {}
      : { nodeDefaultMemoryMb: config.nodeDefaultMemoryMb }),
    forCodegen: false,
  };
  return request;
});

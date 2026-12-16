import { initialCwd } from "alchemy/Util/Node";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import { type AppSpec, glueOf, localDefinitionPath } from "../layers/modules.ts";
import { directoryEntries } from "./components.ts";
import { InvalidConvexProject } from "./errors.ts";
import { bundle, type Entry } from "./esbuild.ts";
import {
  byPackageName,
  externalPackageVersions,
  findExternalPackages,
  type NodeDependency,
} from "./externalPackages.ts";
import type { Module } from "./modules.ts";
import { readProjectConfig, type ProjectConfig } from "./projectConfig.ts";
import { resolveConvexPackage } from "./toolchain.ts";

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

/** The deploy2 request before the deployment credential is attached. */
export interface PushRequest {
  readonly dryRun: false;
  readonly functions: string;
  readonly appDefinition: AppDefinition;
  readonly componentDefinitions: ReadonlyArray<ComponentDefinition>;
  readonly nodeDependencies: ReadonlyArray<NodeDependency>;
  readonly nodeVersion?: string;
  /** `node.defaultMemoryMb` of `convex.json`. */
  readonly nodeDefaultMemoryMb?: number;
  readonly forCodegen: boolean;
}

const defaultDefinition: Entry = {
  module: "convex.config",
  node: false,
  text: 'import { defineApp } from "convex/server";\nconst app = defineApp();\nexport default app;',
};
const special = new Set(["schema", "auth.config", "convex.config"]);

/** Discover files or synthesize virtual entries, then compile one deployment. */
export const buildPushRequest = Effect.fn(function* (
  input:
    | { readonly appDir: string; readonly spec?: never }
    | { readonly spec: AppSpec; readonly appDir?: never },
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const { spec } = input;
  // Virtual entries need a working directory for esbuild's output paths only.
  const rootDir = spec ? initialCwd : yield* fs.realPath(path.resolve(initialCwd, input.appDir));
  const { version } = yield* resolveConvexPackage(spec ? import.meta.dirname : rootDir);
  const config: ProjectConfig =
    spec === undefined
      ? yield* readProjectConfig(rootDir)
      : {
          functions: "convex/",
          nodeVersion: spec.node?.nodeVersion,
          nodeDefaultMemoryMb: spec.node?.defaultMemoryMb,
          includeSourcesContent: spec.bundler?.includeSourcesContent ?? false,
          externalPackages: spec.node?.externalPackages ?? [],
        };
  const functionsDir = path.resolve(rootDir, config.functions);
  const pending = new Map<string, ReadonlyArray<Entry> | string>();
  let entries: ReadonlyArray<Entry>;
  if (spec === undefined) {
    entries = yield* directoryEntries(functionsDir, true);
    if (entries.length === 0)
      return yield* new InvalidConvexProject({
        path: functionsDir,
        message: `No Convex entry points in ${functionsDir}. Check rootDir and convex.json before replacing the deployed app.`,
      });
  } else {
    const glue = yield* glueOf(spec);
    entries = glue.app;
    for (const component of glue.components)
      pending.set(localDefinitionPath(component.name), component.modules);
  }
  const local = [...pending.keys()];
  const allowed = yield* findExternalPackages(
    spec
      ? spec.modules
          .filter((m) => m.node)
          .flatMap((m) => m.functions.map((fn) => path.dirname(fn.main)))
      : rootDir,
    config.externalPackages,
  );
  const imported = new Set<string>();

  // Compiling a definition discovers its direct imports. Each gets its own
  // deployment slot, even when mounted more than once or by several parents.
  const buildPart = Effect.fn(function* (modules: ReadonlyArray<Entry>, dir: string) {
    const options = { rootDir, dir };
    const isRoot = dir === functionsDir;
    const dependencies = new Set<string>(isRoot ? local : []);
    const single = Effect.fn(function* (name: string) {
      const entry =
        modules.find((m) => m.module === name) ??
        (name === "convex.config" ? defaultDefinition : undefined);
      if (!entry) return undefined;
      const files = yield* bundle({
        ...options,
        entries: [entry],
        defaultConfig: entry === defaultDefinition,
        environment: "isolate",
        sourcesContent: false,
        ...(name === "convex.config"
          ? {
              mounts: isRoot ? spec?.components : undefined,
              component: (file: string) => {
                const directory = path.dirname(file);
                const key = path.relative(functionsDir, directory).split(path.sep).join("/");
                if (!key) throw new Error("A component cannot import the root app.");
                if (!pending.has(key)) pending.set(key, directory);
                else if (pending.get(key) !== directory)
                  throw new Error(`Conflicting definitions of component ${key}.`);
                dependencies.add(key);
                return key;
              },
            }
          : {}),
      });
      if (files.length !== 1)
        return yield* new InvalidConvexProject({
          path: name,
          message: `Convex requires exactly one module for ${name}. Check for dynamic imports.`,
        });
      return files[0];
    });
    const definition = yield* single("convex.config");
    if (!definition)
      return yield* new InvalidConvexProject({
        path: rootDir,
        message: "Missing Convex definition.",
      });
    const schema = yield* single("schema");
    const auth = yield* single("auth.config");
    const functions = modules.filter((m) => m.module === undefined || !special.has(m.module));
    const isolate = yield* bundle({
      ...options,
      environment: "isolate",
      entries: functions.filter((m) => !m.node),
      sourcesContent: config.includeSourcesContent,
    });
    const node = yield* bundle({
      ...options,
      environment: "node",
      entries: functions.filter((m) => m.node),
      sourcesContent: config.includeSourcesContent,
      externals: { allowed, imported },
    });
    return {
      definition,
      dependencies: [...dependencies].sort(),
      schema: schema ?? null,
      functions: [...isolate, ...node, ...(auth ? [auth] : [])],
      udfServerVersion: version,
    };
  });

  const {
    functions: changedModules,
    udfServerVersion,
    ...app
  } = yield* buildPart(entries, functionsDir);
  const componentDefinitions: ComponentDefinition[] = [];
  // Map iteration includes new components discovered while building parents.
  for (const [definitionPath, source] of pending) {
    const part = typeof source === "string" ? yield* directoryEntries(source, false) : source;
    componentDefinitions.push({
      definitionPath,
      ...(yield* buildPart(part, path.resolve(functionsDir, definitionPath))),
    });
  }
  componentDefinitions.sort((a, b) =>
    a.definitionPath < b.definitionPath ? -1 : a.definitionPath > b.definitionPath ? 1 : 0,
  );
  const nodeDependencies = yield* externalPackageVersions(allowed, imported);
  // Folder projects preserve the CLI's order on the wire.
  if (spec) nodeDependencies.sort(byPackageName);
  const request: PushRequest = {
    dryRun: false,
    functions: config.functions,
    appDefinition: { ...app, changedModules, unchangedModuleHashes: [], udfServerVersion },
    componentDefinitions,
    nodeDependencies,
    ...(config.nodeVersion === undefined ? {} : { nodeVersion: config.nodeVersion }),
    ...(config.nodeDefaultMemoryMb === undefined
      ? {}
      : { nodeDefaultMemoryMb: config.nodeDefaultMemoryMb }),
    forCodegen: false,
  };
  return request;
});

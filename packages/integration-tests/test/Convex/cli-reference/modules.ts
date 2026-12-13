import type { Environment } from "@alchemy.run/convex/internal/bundle/entryPoints";
import { BundleFailed, InvalidConvexProject } from "@alchemy.run/convex/internal/bundle/errors";
import {
  externalPackageVersions,
  findExternalPackages,
  type NodeDependency,
} from "@alchemy.run/convex/internal/bundle/externalPackages";
import type { Module } from "@alchemy.run/convex/internal/bundle/modules";
// Ported from convex 1.48.0, src/bundler/index.ts (doEsbuild, bundle, bundleSchema, bundleAuthConfig)
// and src/bundler/debugBundle.ts (innerEsbuild). This code is the same in convex 1.51.1.
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import { type Esbuild, type Metafile, runBuild } from "./esbuild.ts";
import {
  asyncHooksShimPlugin,
  externalPackagesPlugin,
  type RunPromise,
  serverOnlyPlugin,
  wasmPlugin,
} from "./plugins.ts";
export type { Module } from "@alchemy.run/convex/internal/bundle/modules";
export interface BundleInput {
  readonly esbuild: Esbuild;
  /** The folder that the CLI runs in. Paths in comments and source maps are relative to it. */
  readonly appDir: string;
  /** The functions folder of the app or of a component. */
  readonly dir: string;
  /** Absolute paths. */
  readonly entryPoints: ReadonlyArray<string>;
  readonly environment: Environment;
  /** The `node.externalPackages` of `convex.json`. Only the app's Node.js bundle has them. */
  readonly externalPackages?: ReadonlyArray<string>;
  /** The rule of convex 1.51.1 and later for an import of an external package. */
  readonly externalByRealPath?: boolean;
  /**
   * The folder whose `package.json` and `node_modules` name the external
   * packages, when it is not `appDir`. With it a listed package that cannot
   * be external stops the build.
   */
  readonly externalPackagesFrom?: string;
  readonly includeSourcesContent?: boolean;
  /** `false` makes one module for each entry point, with no shared chunks. */
  readonly splitting?: boolean;
  /**
   * More esbuild `define` entries. The CLI has none, so a bundle made with
   * them is not the one that `convex deploy` makes.
   */
  readonly define?: Readonly<Record<string, string>>;
}

export interface BundleOutput {
  readonly modules: ReadonlyArray<Module>;
  readonly nodeDependencies: ReadonlyArray<NodeDependency>;
}

/**
 * Fails when a file that esbuild read has another size on disk now: it changed
 * during the build. `skipped` names the inputs that are not files on disk.
 */
export const checkInputsUnchanged = Effect.fn(function* (
  appDir: string,
  inputs: Metafile["inputs"],
  skipped: (relPath: string) => boolean,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  for (const [relPath, input] of Object.entries(inputs)) {
    if (skipped(relPath)) continue;
    const file = path.resolve(appDir, relPath);
    if (Number((yield* fs.stat(file)).size) !== input.bytes) {
      return yield* new BundleFailed({
        errors: [`${file} changed during the build`],
        message: `The file ${file} changed during the build. Deploy again.`,
      });
    }
  }
});

/** What a plugin made, and what esbuild marks as disabled. */
const isGeneratedInput = (relPath: string) =>
  relPath.includes("(disabled):") ||
  relPath.startsWith("wasm-binary:") ||
  relPath.startsWith("wasm-stub:") ||
  relPath.startsWith("server-only-stub:") ||
  relPath.startsWith("async-hooks-shim:");

/** Bundles entry points of one environment into the modules that the server stores. */
export const bundleModules = Effect.fn(function* (input: BundleInput) {
  if (input.entryPoints.length === 0) {
    const empty: BundleOutput = { modules: [], nodeDependencies: [] };
    return empty;
  }
  const path = yield* Path.Path;
  const run: RunPromise = Effect.runPromiseWith(
    yield* Effect.context<FileSystem.FileSystem | Path.Path>(),
  );
  const externalPackages = yield* findExternalPackages(
    input.externalPackagesFrom ?? input.appDir,
    input.externalPackages ?? [],
    input.externalPackagesFrom !== undefined,
  );
  const imported = new Set<string>();
  const isolate = input.environment === "isolate";

  const { outputFiles, inputs } = yield* runBuild(input.esbuild, {
    absWorkingDir: input.appDir,
    entryPoints: input.entryPoints,
    bundle: true,
    platform: isolate ? "browser" : "node",
    format: "esm",
    target: "esnext",
    jsx: "automatic",
    outdir: "out",
    outbase: input.dir,
    conditions: ["convex", "module"],
    plugins: [
      ...(isolate ? [asyncHooksShimPlugin] : []),
      serverOnlyPlugin,
      externalPackagesPlugin(run, externalPackages, imported, input.externalByRealPath ?? false),
      wasmPlugin(run, path),
    ],
    write: false,
    sourcemap: true,
    sourcesContent: input.includeSourcesContent ?? false,
    splitting: input.splitting ?? true,
    chunkNames: path.join(isolate ? "_deps" : path.join("_deps", "node"), "[hash]"),
    treeShaking: true,
    minifySyntax: true,
    minifyIdentifiers: true,
    // The server reads the source maps by line, so the code keeps its lines.
    minifyWhitespace: false,
    keepNames: true,
    define: { "process.env.NODE_ENV": '"production"', ...input.define },
    metafile: true,
    logLevel: "silent",
  });
  yield* checkInputsUnchanged(input.appDir, inputs, isGeneratedInput);

  const outDir = path.join(input.appDir, "out");
  const texts = new Map(
    outputFiles.map((file) => [
      path.relative(outDir, file.path).split(path.sep).join("/"),
      file.text,
    ]),
  );
  const modules: Array<Module> = [];
  for (const [modulePath, source] of texts) {
    if (modulePath.endsWith(".map")) continue;
    const sourceMap = texts.get(`${modulePath}.map`);
    // The CLI writes the keys in this order.
    modules.push({
      path: modulePath,
      source,
      environment: input.environment,
      ...(sourceMap === undefined || sourceMap === "" ? {} : { sourceMap }),
    });
  }
  const output: BundleOutput = {
    modules,
    nodeDependencies: yield* externalPackageVersions(externalPackages, imported),
  };
  return output;
});

const firstExisting = Effect.fn(function* (candidates: ReadonlyArray<string>) {
  const fs = yield* FileSystem.FileSystem;
  for (const candidate of candidates) {
    if (yield* fs.exists(candidate)) return candidate;
  }
  return undefined;
});

/** Bundles `schema.ts` or `schema.js` of the functions folder `dir`, when there is one. */
export const bundleSchema = Effect.fn(function* (
  input: Pick<BundleInput, "esbuild" | "appDir" | "dir" | "define">,
) {
  const path = yield* Path.Path;
  const schema = yield* firstExisting([
    path.join(input.dir, "schema.ts"),
    path.join(input.dir, "schema.js"),
  ]);
  if (schema === undefined) return undefined;
  // The CLI does not pass `includeSourcesContent` to this bundle.
  return yield* bundleModules({ ...input, entryPoints: [schema], environment: "isolate" });
});

/** Bundles `auth.config.ts` or `auth.config.js` of the app as one module, when there is one. */
export const bundleAuthConfig = Effect.fn(function* (
  input: Pick<BundleInput, "esbuild" | "appDir" | "dir">,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const typescript = path.join(input.dir, "auth.config.ts");
  const javascript = path.join(input.dir, "auth.config.js");
  const hasTypescript = yield* fs.exists(typescript);
  const hasJavascript = yield* fs.exists(javascript);
  if (hasTypescript && hasJavascript) {
    return yield* new InvalidConvexProject({
      path: javascript,
      message: `Both ${javascript} and ${typescript} exist. Keep one of them.`,
    });
  }
  if (!hasTypescript && !hasJavascript) return undefined;
  // The CLI does not pass `includeSourcesContent` to this bundle.
  return yield* bundleModules({
    ...input,
    entryPoints: [hasTypescript ? typescript : javascript],
    environment: "isolate",
    splitting: false,
  });
});

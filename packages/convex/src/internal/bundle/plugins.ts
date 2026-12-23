// Alchemy modifications are licensed under Apache-2.0.
// This file includes third-party code; see /THIRD_PARTY_LICENSES.md.
// Ported from convex 1.48.0, src/bundler/debugBundle.ts (async_hooks shim),
// src/bundler/serverOnly.ts, src/bundler/wasm.ts and src/bundler/external.ts (createExternalPlugin).
// The first three are the same in convex 1.51.1; the change of external.ts in 1.51.1 is ported.
// The text of each generated module is the CLI's text: its source map depends on it.
import { parsePackageRootFromSpecifier } from "alchemy/Bundle/InstalledPackages";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import type * as Path from "effect/Path";
import type { OnLoadResult, Plugin } from "esbuild";
import { isExternalPackage, resolveNodeModule } from "./externalPackages.ts";

/** Runs an effect from an esbuild callback, with the services of the build. */
type RunPromise = <A, E>(
  effect: Effect.Effect<A, E, FileSystem.FileSystem | Path.Path>,
) => Promise<A>;

/** The Convex runtime has `AsyncLocalStorage` as a global, not as the `async_hooks` module. */
export const asyncHooksShimPlugin: Plugin = {
  name: "convex-async-hooks-shim",
  setup(build) {
    build.onResolve({ filter: /^(node:)?async_hooks$/ }, (args) => ({
      path: args.path,
      namespace: "async-hooks-shim",
    }));
    build.onLoad({ filter: /.*/, namespace: "async-hooks-shim" }, () => ({
      contents: `
            export const AsyncLocalStorage = globalThis.AsyncLocalStorage;
            export const AsyncResource = globalThis.AsyncResource;
            export default { AsyncLocalStorage, AsyncResource };
          `,
      loader: "js",
    }));
  },
};

/** `import "server-only"` becomes an empty module. */
export const serverOnlyPlugin: Plugin = {
  name: "convex-server-only",
  setup(build) {
    build.onResolve({ filter: /^server-only$/ }, (args) => ({
      path: args.path,
      namespace: "server-only-stub",
    }));
    build.onLoad({ filter: /.*/, namespace: "server-only-stub" }, () => ({
      contents: "",
      loader: "js",
    }));
  },
};

const readBinary = Effect.fn(function* (file: string) {
  const fs = yield* FileSystem.FileSystem;
  const result: OnLoadResult = { contents: yield* fs.readFile(file), loader: "binary" };
  return result;
});

/** A `.wasm` import becomes a module that compiles the file's bytes. */
export const wasmPlugin = (run: RunPromise, path: Path.Path): Plugin => ({
  name: "convex-wasm",
  setup(build) {
    build.onResolve({ filter: /\.wasm$/ }, (args) => {
      if (args.namespace === "wasm-stub") return { path: args.path, namespace: "wasm-binary" };
      if (args.resolveDir === "") return undefined;
      return {
        path: path.isAbsolute(args.path) ? args.path : path.join(args.resolveDir, args.path),
        namespace: "wasm-stub",
      };
    });
    build.onLoad({ filter: /.*/, namespace: "wasm-stub" }, (args) => ({
      contents: `import wasm from ${JSON.stringify(args.path)}
          export default new WebAssembly.Module(wasm)`,
    }));
    build.onLoad({ filter: /.*/, namespace: "wasm-binary" }, (args) => run(readBinary(args.path)));
  },
});

/**
 * Leaves an import of an external package out of the bundle, when the import
 * resolves to the copy next to the app's `package.json`. `imported` collects
 * the names of the packages that were left out.
 */
export const externalPackagesPlugin = (
  run: RunPromise,
  externalPackages: ReadonlyMap<string, string>,
  imported: Set<string>,
): Plugin => ({
  name: "convex-node-externals",
  setup(build) {
    build.onResolve({ namespace: "file", filter: /.*/ }, async (args) => {
      const name = parsePackageRootFromSpecifier(args.path);
      const packagePath = name && externalPackages.get(name);
      if (!name || !packagePath) return null;
      const resolved = await run(resolveNodeModule(name, args.resolveDir));
      if (resolved === undefined) return null;
      if (!(await run(isExternalPackage(packagePath, resolved)))) return null;
      imported.add(name);
      return { path: args.path, external: true };
    });
  },
});

import { isBuiltin } from "node:module";
import * as Bundle from "alchemy/Bundle/Bundle";
import { ResourceContext } from "alchemy/ResourceContext";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Base64Url from "effect/encoding/Base64Url";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import type * as rolldown from "rolldown";
import type { GlueModule } from "../layers/glue.ts";
import type { Environment } from "./entryPoints.ts";
import { BundleFailed, GeneratedCodeMissing } from "./errors.ts";
import { isExternalPackage, packageNameOf, resolveNodeModule } from "./externalPackages.ts";
import type { Module } from "./modules.ts";

/** A discovered file and a virtual entry have the same public name and runtime. */
export type Entry =
  | GlueModule
  | { readonly module: string; readonly node: boolean; readonly file: string };

const GLUE = "\0convex-glue:";
const ASYNC_HOOKS = "\0convex-async-hooks";
const SERVER_ONLY = "\0convex-server-only";
const WASM = "\0convex-wasm:";
const ASYNC_HOOKS_SHIM = `export const AsyncLocalStorage = globalThis.AsyncLocalStorage;
export const AsyncResource = globalThis.AsyncResource;
export default { AsyncLocalStorage, AsyncResource };
`;

export const componentAddress = (path: string) => `./_componentDeps/${Base64Url.encode(path)}`;

interface Options {
  readonly rootDir: string;
  readonly entries: ReadonlyArray<Entry>;
  readonly environment: Environment;
  readonly sourcesContent: boolean;
  readonly pure: ReadonlyArray<string>;
  readonly externals?: {
    readonly allowed: ReadonlyMap<string, string>;
    readonly imported: Set<string>;
    readonly byRealPath: boolean;
  };
  /** Only a definition can mount components. Resolve each import once and queue its folder. */
  readonly component?: (definitionFile: string) => string;
}

const plugin = Effect.fn(function* (options: Options) {
  const path = yield* Path.Path;
  const fs = yield* FileSystem.FileSystem;
  const run = Effect.runPromiseWith(yield* Effect.context<FileSystem.FileSystem | Path.Path>());
  const texts = new Map(
    options.entries.flatMap((e) => ("text" in e ? [[GLUE + e.module, e.text] as const] : [])),
  );
  const anchor = path.join(options.rootDir, "convex-glue.ts");
  const result: rolldown.Plugin = {
    name: "convex:entries",
    async resolveId(source, importer) {
      if (texts.has(source)) return source;
      if (source === "server-only") return SERVER_ONLY;
      if (
        options.environment === "isolate" &&
        (source === "async_hooks" || source === "node:async_hooks")
      )
        return ASYNC_HOOKS;
      if (importer === undefined) return null;
      const virtual = texts.has(importer);
      const from = virtual ? anchor : importer;
      if (options.component) {
        if (virtual && source.startsWith("./_componentDeps/"))
          return { id: source, external: true };
        if (/(?:^|\/)convex\.config(?:\.[jt]s)?$/.test(source)) {
          // Some package export maps only expose the extension-qualified name.
          const candidates = source.endsWith(".js")
            ? [source, source.slice(0, -3) + ".ts"]
            : source.endsWith(".ts")
              ? [source]
              : [source, source + ".js", source + ".ts"];
          for (const candidate of candidates) {
            const found = await this.resolve(candidate, from, { skipSelf: true });
            if (found && !found.external)
              return { id: componentAddress(options.component(found.id)), external: true };
          }
          this.error("Cannot resolve component " + source + " from " + from);
        }
      }
      if (source.endsWith(".wasm")) {
        const found = await this.resolve(source, from, { skipSelf: true });
        if (found && !found.external) return WASM + found.id;
      }
      if (options.externals && !source.startsWith(".") && !path.isAbsolute(source)) {
        const name = packageNameOf(source);
        const allowed = options.externals.allowed.get(name);
        if (allowed) {
          const resolved = await run(resolveNodeModule(name, path.dirname(from)));
          if (
            resolved &&
            (await run(isExternalPackage(allowed, resolved, options.externals.byRealPath)))
          ) {
            options.externals.imported.add(name);
            return { id: source, external: true };
          }
        }
      }
      if (virtual) return this.resolve(source, from, { skipSelf: true });
      return null;
    },
    // A package root may re-export Node-only deployment code. Inspect the
    // surviving imports after tree-shaking, when unused exports are gone.
    generateBundle(_, output) {
      for (const chunk of Object.values(output)) {
        if (chunk.type !== "chunk") continue;
        for (const id of [...chunk.imports, ...chunk.dynamicImports]) {
          if (Object.hasOwn(output, id)) continue;
          if (options.component && id.startsWith("./_componentDeps/")) continue;
          if (
            options.environment === "node" &&
            (isBuiltin(id) || options.externals?.imported.has(packageNameOf(id)))
          )
            continue;
          this.error(
            `Cannot deploy ${chunk.fileName} to the ${options.environment} runtime with unresolved import "${id}".`,
          );
        }
      }
    },
    async load(id) {
      if (id === ASYNC_HOOKS) return { code: ASYNC_HOOKS_SHIM, moduleType: "js" };
      if (id === SERVER_ONLY) return { code: "", moduleType: "js" };
      if (id.startsWith(WASM)) {
        const bytes = await run(fs.readFile(id.slice(WASM.length)));
        return {
          code: `export default new WebAssembly.Module(new Uint8Array([${bytes.join(",")}]))`,
          moduleType: "js",
        };
      }
      const code = texts.get(id);
      return code === undefined ? null : { code, moduleType: "ts" };
    },
  };
  return result;
});

const textOf = (content: string | Uint8Array) =>
  typeof content === "string" ? content : new TextDecoder().decode(content);

/** The same Alchemy build for real entries and the bridge modules of Effect classes. */
export const bundle = Effect.fn(function* (input: Options) {
  if (!input.entries.length) return [];
  const isolate = input.environment === "isolate";
  const virtual = input.entries.some((e) => "text" in e);
  const output = yield* Bundle.build(
    {
      input: Object.fromEntries(
        input.entries.map((e) => [e.module, "file" in e ? e.file : GLUE + e.module]),
      ),
      cwd: input.rootDir,
      platform: isolate ? "browser" : "node",
      resolve: { conditionNames: ["convex", "module", isolate ? "browser" : "node", "default"] },
      plugins: [yield* plugin(input)],
      // "use node" has already selected the runtime. The plugin checks any
      // unresolved imports left in the output.
      checks: { unresolvedImport: false, moduleLevelDirective: false },
      transform: {
        define: {
          "process.env.NODE_ENV": '"production"',
          // The class location is deploy-time metadata. Convex isolates reject import.meta.
          ...(virtual && isolate ? { "import.meta.url": "undefined" } : {}),
        },
      },
    },
    {
      format: "esm",
      sourcemap: "hidden",
      sourcemapExcludeSources: !input.sourcesContent,
      minify: { compress: true, mangle: true, codegen: { removeWhitespace: false } },
      comments: { legal: true, annotation: false, jsdoc: false },
      entryFileNames: "[name].js",
      chunkFileNames: isolate ? "_deps/[hash].js" : "_deps/node/[hash].js",
      hashCharacters: "hex",
      keepNames: true,
    },
    { pure: { packages: input.pure } },
  ).pipe(
    // A push combines several builds. The default resource output directory
    // would be cleared by each one and change the relative paths in the maps.
    // Use the same in-memory output as a standalone Bundle.build call.
    Effect.updateContext((context: Context.Context<never>) =>
      Context.omit(ResourceContext)(context),
    ),
    Effect.mapError(({ message }) =>
      /_generated[\\/]/.test(message)
        ? new GeneratedCodeMissing({
            errors: [message],
            message: `A generated import is missing. Run \`convex codegen\` first.\n${message}`,
          })
        : new BundleFailed({ errors: [message], message }),
    ),
  );
  const files = new Map(output.files.map((file) => [file.path, textOf(file.content)]));
  const modules: Module[] = [];
  for (const [path, source] of files) {
    if (path.endsWith(".map")) continue;
    const sourceMap = files.get(path + ".map");
    modules.push({
      path,
      source,
      environment: input.environment,
      ...(sourceMap === undefined ? {} : { sourceMap }),
    });
  }
  return modules;
});

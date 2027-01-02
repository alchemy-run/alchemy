// Alchemy modifications are licensed under Apache-2.0.
// This file includes third-party code; see /THIRD_PARTY_LICENSES.md.
// Ported from convex 1.48.0, src/bundler/index.ts, src/bundler/debugBundle.ts
// and src/cli/lib/components/definition/bundle.ts.
import { dirname } from "node:path";
import type { ModuleConfig, ModuleEnvironment } from "@distilled.cloud/convex/unstable/functions";
import { bundleErrorFromUnknown } from "alchemy/Bundle/Bundle";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import type { BuildOptions, Plugin } from "esbuild";
import type { GlueModule } from "../layers/glue.ts";
import { componentAddress, type ComponentSpec } from "../layers/modules.ts";
import { GeneratedCodeMissing } from "./errors.ts";
import {
  asyncHooksShimPlugin,
  externalPackagesPlugin,
  serverOnlyPlugin,
  wasmPlugin,
} from "./plugins.ts";

export type Entry =
  | GlueModule
  | {
      readonly file: string;
      readonly node: boolean;
      /** Only the special files selected during discovery have a role. esbuild names ordinary files. */
      readonly module?: string;
    };

interface Options {
  readonly rootDir: string;
  readonly dir: string;
  readonly defaultConfig?: boolean;
  readonly entries: ReadonlyArray<Entry>;
  readonly environment: ModuleEnvironment;
  readonly sourcesContent: boolean;
  readonly externals?: {
    readonly allowed: ReadonlyMap<string, string>;
    readonly imported: Set<string>;
  };
  readonly mounts?: ReadonlyArray<ComponentSpec> | undefined;
  readonly component?: (definitionFile: string) => string;
  /** The text of files that a resource makes, by absolute path. */
  readonly generated?: ReadonlyMap<string, string>;
}

/** An import of a generated file gets its text from the deploy, whatever the disk holds. */
const generatedFiles = (texts: ReadonlyMap<string, string>, path: Path.Path): Plugin => ({
  name: "convex-generated",
  setup(build) {
    // The file may not exist, so resolve its relative imports here.
    build.onResolve({ filter: /^\.\.?\// }, ({ path: source, resolveDir }) => {
      const file = path.resolve(resolveDir, source);
      return texts.has(file) ? { path: file } : undefined;
    });
    build.onLoad({ filter: /.*/ }, ({ path: file }) => {
      const contents = texts.get(file);
      return contents === undefined
        ? undefined
        : { contents, loader: "default", resolveDir: path.dirname(file) };
    });
  },
});

/**
 * esbuild reads the whole package root before it removes unused code, and
 * stops at the Node.js imports of the deploy code. Report the cause instead.
 */
const packageRootPlugin: Plugin = {
  name: "convex-package-root",
  setup(build) {
    build.onResolve({ filter: /^@alchemy\.run\/convex$/ }, () => ({
      errors: [
        {
          text: 'A file in `convex/`, or one that `Convex.serve` or `Convex.http` names as `main`, cannot import "@alchemy.run/convex". Import "@alchemy.run/convex/Server" there and in the modules it imports.',
        },
      ],
    }));
  },
};

/** Convex resolves component imports to deployment addresses instead of inlining them. */
const components = (register: (file: string) => string, mounts: Options["mounts"]): Plugin => ({
  name: "convex-components",
  setup(build) {
    build.onResolve({ filter: /^\.\/_componentDeps\//, namespace: "convex-glue" }, ({ path }) => ({
      path,
      external: true,
    }));
    build.onResolve(
      { filter: /^alchemy-component:|(^|\/)convex\.config(\.[jt]s)?$/ },
      async (args) => {
        if (args.kind === "entry-point" || !args.namespace) return;
        let source = args.path;
        let resolveDir = args.resolveDir;
        // Each generated import belongs to the module that declared that mount.
        if (args.namespace === "convex-glue" && source.startsWith("alchemy-component:")) {
          const mount = mounts?.[Number(source.slice("alchemy-component:".length))];
          if (!mount || !("from" in mount)) throw new Error("Unknown component " + source);
          source = mount.from;
          resolveDir = dirname(mount.main);
        }
        // Some packages export only the extension-qualified config.
        const candidates = source.endsWith(".js")
          ? [source, source.slice(0, -3) + ".ts"]
          : source.endsWith(".ts")
            ? [source]
            : [source, source + ".js", source + ".ts"];
        for (const candidate of candidates) {
          const result = await build.resolve(candidate, {
            kind: args.kind,
            resolveDir,
          });
          if (result.path) return { path: componentAddress(register(result.path)), external: true };
        }
        return { errors: [{ text: `Cannot resolve component ${source} from ${args.importer}` }] };
      },
    );
  },
});

const failure = (cause: unknown) => {
  const message = String(cause);
  return /Could not resolve "[^"]*_generated[\\/]/.test(message)
    ? new GeneratedCodeMissing({
        message: `A generated import is missing. Run \`convex codegen\` first.\n${message}`,
      })
    : bundleErrorFromUnknown(cause);
};

/** Definitions are single files. Function modules share chunks within one runtime. */
export const bundle = Effect.fn(function* (input: Options) {
  if (!input.entries.length) return [];
  const path = yield* Path.Path;
  const run = Effect.runPromiseWith(yield* Effect.context<FileSystem.FileSystem | Path.Path>());
  const { rootDir, dir, component, externals } = input;
  const isolate = input.environment === "isolate";
  const texts = new Map<string, string>();
  const entryPoints = input.entries.map((entry) => {
    if ("file" in entry)
      return component
        ? "./" + path.relative(rootDir, entry.file).split(path.sep).join("/")
        : entry.file;
    // The CLI uses this exact path and namespace in maps for apps without a config.
    const file = input.defaultConfig
      ? "./" + path.relative(rootDir, path.join(dir, "convex.config.js")).split(path.sep).join("/")
      : "./" + entry.module + ".ts";
    texts.set(file, entry.text);
    return input.defaultConfig ? file : { in: file, out: entry.module };
  });
  const plugins: Plugin[] = [];
  if (texts.size) {
    const namespace = input.defaultConfig ? "convex-virtual-config" : "convex-glue";
    plugins.push({
      name: namespace,
      setup(build) {
        // esbuild may prefix a bare entry with "./" when that file exists on disk.
        // Every entry in this build is virtual. Never let it resolve to a real file.
        build.onResolve({ filter: /.*/ }, ({ kind, path }) => {
          if (kind !== "entry-point") return;
          return texts.has(path)
            ? { path, namespace }
            : { errors: [{ text: "Unknown virtual entry " + path }] };
        });
        build.onLoad({ filter: /.*/, namespace }, (args) => ({
          contents: texts.get(args.path),
          loader: input.defaultConfig ? "js" : "ts",
          resolveDir: input.defaultConfig ? dir : import.meta.dirname,
        }));
      },
    });
  }
  if (input.generated?.size) plugins.push(generatedFiles(input.generated, path));
  if (component) plugins.push(components(component, input.mounts));
  else {
    if (isolate) plugins.push(asyncHooksShimPlugin, packageRootPlugin);
    plugins.push(serverOnlyPlugin);
    if (externals) plugins.push(externalPackagesPlugin(run, externals.allowed, externals.imported));
    plugins.push(wasmPlugin(run, path));
  }
  const options: BuildOptions = component
    ? {
        // Virtual definitions have no disk path. Emit beside the other virtual
        // outputs so their source maps don't include the checkout's absolute path.
        outdir: texts.size && !input.defaultConfig ? "out" : path.parse(rootDir).root,
        outbase: path.parse(rootDir).root,
        minify: true,
      }
    : {
        outdir: "out",
        outbase: dir,
        jsx: "automatic",
        sourcesContent: input.sourcesContent,
        splitting: input.entries[0]?.module !== "auth.config",
        chunkNames: path.join(isolate ? "_deps" : "_deps/node", "[hash]"),
        treeShaking: true,
        minifySyntax: true,
        minifyIdentifiers: true,
        define: {
          "process.env.NODE_ENV": '"production"',
          // The source location is deploy-time metadata. Isolates reject import.meta.
          ...(texts.size && isolate ? { "import.meta.url": "undefined" } : {}),
        },
      };
  const { outputFiles } = yield* Effect.tryPromise({
    try: async () =>
      (await import("esbuild")).build({
        ...options,
        absWorkingDir: rootDir,
        entryPoints,
        bundle: true,
        platform: isolate ? "browser" : "node",
        format: "esm",
        target: "esnext",
        conditions: ["convex", "module"],
        plugins,
        write: false,
        sourcemap: true,
        keepNames: true,
        logLevel: "silent",
      }),
    catch: failure,
  });
  const files = new Map(outputFiles.map((file) => [file.path, file.text]));
  const modules: ModuleConfig[] = [];
  for (const [file, source] of files) {
    if (file.endsWith(".map")) continue;
    const sourceMap = files.get(file + ".map");
    // The CLI serializes definition and function fields in different orders.
    modules.push(
      component
        ? { path: "convex.config.js", source, sourceMap, environment: "isolate" }
        : {
            path: path.relative(path.join(rootDir, "out"), file).split(path.sep).join("/"),
            source,
            environment: input.environment,
            sourceMap,
          },
    );
  }
  return modules;
});

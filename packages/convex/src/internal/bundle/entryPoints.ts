// Alchemy modifications are licensed under Apache-2.0.
// This file includes third-party code; see /THIRD_PARTY_LICENSES.md.
// Ported from convex 1.48.0, src/bundler/index.ts (walkDir, entryPoints, determineEnvironment).
// Directive parsing follows convex 1.51.2, src/bundler/index.ts (hasUseNodeDirective).

import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Order from "effect/Order";
import * as Path from "effect/Path";
import type { PlatformError } from "effect/PlatformError";
import { InvalidConvexProject } from "./errors.ts";

interface EntryPoints {
  /** Absolute paths, in the CLI's order. */
  readonly isolate: ReadonlyArray<string>;
  readonly node: ReadonlyArray<string>;
}

const ENTRY_POINT_EXTENSIONS = [".js", ".mjs", ".cjs", ".ts", ".tsx", ".mts", ".cts", ".jsx"];

/** Whether the file at `relPath` (from the functions folder, with `/`) is a module by its name. */
export const isEntryPointPath = (relPath: string): boolean => {
  const base = relPath.slice(relPath.lastIndexOf("/") + 1);
  return (
    ENTRY_POINT_EXTENSIONS.some((extension) => relPath.endsWith(extension)) &&
    !relPath.startsWith("_generated/") &&
    !base.startsWith(".") &&
    !base.startsWith("#") &&
    base !== "schema.ts" &&
    base !== "schema.js" &&
    // Keeps out `auth.config.ts`, `convex.config.ts` and test files such as `x.test.ts`.
    base.split(".").length <= 2 &&
    !relPath.includes(" ")
  );
};

/** A TypeScript file without `import` or `export` is not a module, and the CLI skips it. */
export const isTypeScriptModule = (relPath: string, source: string): boolean =>
  (!relPath.endsWith(".ts") && !relPath.endsWith(".tsx")) ||
  /^\s{0,100}(import|export)/m.test(source);

/** These modules run only in the Convex runtime. */
const mustBeIsolate = (relPath: string): boolean =>
  ["http", "crons", "schema", "auth.config"].includes(relPath.replace(/\.[^/.]+$/, ""));

/** Only files that mention "use node" need the parser. Never guess the runtime on a parse error. */
export const environmentOf = Effect.fn(function* (relPath: string, source: string) {
  const invalid = (message: string) => new InvalidConvexProject({ path: relPath, message });
  const node =
    source.includes("use node") &&
    (yield* Effect.tryPromise({
      try: async () => {
        const { parseAst } = await import("rolldown/parseAst");
        // In .ts files, <T>value is a type assertion. Only enable JSX for JSX loaders.
        const lang = /\.[jt]sx$/.test(relPath) ? "tsx" : "ts";
        const { body } = parseAst(source, { sourceType: "module", lang }, relPath);
        return body.some((node) => "directive" in node && node.directive === "use node");
      },
      catch: (cause) => invalid(`Cannot determine the runtime for ${relPath}: ${String(cause)}`),
    }));
  if (node && mustBeIsolate(relPath))
    return yield* invalid(`"use node" directive is not allowed for ${relPath}.`);
  if (!node && relPath.startsWith("actions/"))
    return yield* invalid(
      `${relPath} is in the actions/ subfolder but has no "use node" directive. Convex requires the directive for every file in that folder.`,
    );
  return node ? ("node" as const) : ("isolate" as const);
});

/**
 * The files below `dir`, each folder in character code order. A folder with a
 * TypeScript or JavaScript component definition is left out. Symbolic links are left
 * out, as in the CLI.
 */
const walk: (
  dir: string,
) => Effect.Effect<ReadonlyArray<string>, PlatformError, FileSystem.FileSystem | Path.Path> =
  Effect.fn(function* (dir: string) {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const entries = yield* fs.readDirectoryEntries(dir);
    const files: Array<string> = [];
    for (const entry of entries.toSorted((a, b) => Order.String(a.name, b.name))) {
      const child = path.join(dir, entry.name);
      if (entry.type === "File") {
        files.push(child);
      } else if (entry.type === "Directory") {
        if (yield* fs.exists(path.join(child, "convex.config.ts"))) continue;
        if (yield* fs.exists(path.join(child, "convex.config.js"))) continue;
        const nested = yield* walk(child);
        files.push(...nested);
      }
    }
    return files;
  });

/**
 * The modules of the functions folder `dir`, split by the environment they run
 * in. A file in `generated` is left out: the deploy supplies its text, and a
 * copy on disk can be stale.
 */
export const findEntryPoints = Effect.fn(function* (
  dir: string,
  generated?: { has(file: string): boolean },
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const candidates: Array<{ readonly file: string; readonly relPath: string }> = [];
  for (const file of yield* walk(dir)) {
    if (generated?.has(file)) continue;
    const relPath = path.relative(dir, file).split(path.sep).join("/");
    if (relPath.startsWith("_deps/")) {
      return yield* new InvalidConvexProject({
        path: file,
        message: `${file} is in the "_deps" folder, which is reserved for bundled dependencies. Move the file to another folder.`,
      });
    }
    if (isEntryPointPath(relPath)) candidates.push({ file, relPath });
  }

  const isolate: Array<string> = [];
  const node: Array<string> = [];
  for (const { file, relPath } of candidates) {
    const source = yield* fs.readFileString(file);
    if (!isTypeScriptModule(relPath, source)) continue;
    const environment = yield* environmentOf(relPath, source);
    (environment === "node" ? node : isolate).push(file);
  }
  const entryPoints: EntryPoints = { isolate, node };
  return entryPoints;
});

// Alchemy modifications are licensed under Apache-2.0.
// This file includes third-party code; see /THIRD_PARTY_LICENSES.md.
// Ported from convex 1.48.0, src/cli/lib/components/definition/directoryStructure.ts.
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import { findEntryPoints } from "./entryPoints.ts";
import { InvalidConvexProject } from "./errors.ts";
import type { Entry } from "./esbuild.ts";

/** Read ordinary Convex files, keeping schema and auth separate from the function chunks. */
export const directoryEntries = Effect.fn(function* (
  directory: string,
  isRoot: boolean,
  generated?: { has(file: string): boolean },
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  if (!(yield* fs.exists(directory)))
    return yield* new InvalidConvexProject({
      path: directory,
      message: `The functions folder ${directory} does not exist. Check rootDir and convex.json.`,
    });
  if ((yield* fs.stat(directory)).type !== "Directory")
    return yield* new InvalidConvexProject({ path: directory, message: "Not a directory" });
  const entries: Entry[] = [];
  const tsConfig = path.join(directory, "convex.config.ts");
  const config = (yield* fs.exists(tsConfig)) ? tsConfig : path.join(directory, "convex.config.js");
  if (yield* fs.exists(config)) {
    if ((yield* fs.stat(config)).type !== "File")
      return yield* new InvalidConvexProject({
        path: config,
        message: "Component definition must be a file.",
      });
    entries.push({ module: "convex.config", file: config, node: false });
  }
  const specials = isRoot ? ["auth.config", "schema"] : ["schema"];
  for (const name of specials) {
    const ts = path.join(directory, name + ".ts"),
      js = path.join(directory, name + ".js");
    const hasTs = yield* fs.exists(ts);
    const hasJs = yield* fs.exists(js);
    if (hasTs && hasJs)
      return yield* new InvalidConvexProject({
        path: js,
        message: `Both ${ts} and ${js} exist. Remove one of them.`,
      });
    if (hasTs || hasJs) entries.push({ module: name, file: hasTs ? ts : js, node: false });
  }
  const found = yield* findEntryPoints(directory, generated);
  if (!isRoot && found.node.length)
    return yield* new InvalidConvexProject({
      path: directory,
      message: 'The "use node" directive is not supported in components.',
    });
  const names = new Set(entries.map((entry) => entry.module));
  for (const environment of ["isolate", "node"] as const) {
    for (const file of found[environment]) {
      const name = path
        .relative(directory, file)
        .split(path.sep)
        .join("/")
        .replace(/\.[^.]+$/, "");
      if (names.has(name))
        return yield* new InvalidConvexProject({
          path: file,
          message: `Multiple files provide the module ${name}.`,
        });
      names.add(name);
      entries.push({ file, node: environment === "node" });
    }
  }
  return entries;
});

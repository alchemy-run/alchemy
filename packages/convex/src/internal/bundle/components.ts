// Ported from convex 1.48.0, src/cli/lib/components/definition/bundle.ts
// (componentGraph, bundleDefinitions, registerEsbuildReads) and directoryStructure.ts.
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import { findEntryPoints } from "./entryPoints.ts";
import { InvalidConvexProject } from "./errors.ts";
import type { Entry } from "./rolldown.ts";

/** A folder that holds an app or a component. All paths are absolute. */
export interface ComponentDirectory {
  readonly isRoot: boolean;
  readonly path: string;
  /** `convex.config.ts` or `convex.config.js` in `path`. The file is absent when `hasConfig` is false. */
  readonly definitionPath: string;
  readonly hasConfig: boolean;
}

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

/** The component's identity in a push request: its folder relative to the app's functions folder. */
export const definitionPathOf = (
  path: Path.Path,
  root: ComponentDirectory,
  component: ComponentDirectory,
): string => path.relative(root.path, component.path).split(path.sep).join("/");

/** Read ordinary Convex files, keeping schema and auth separate from the function chunks. */
export const directoryEntries = Effect.fn(function* (directory: string, isRoot: boolean) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  if (!(yield* fs.exists(directory)))
    return yield* new InvalidConvexProject({
      path: directory,
      message: `The functions folder ${directory} does not exist. Check rootDir and convex.json.`,
    });
  const result = yield* componentDirectory(directory, isRoot);
  if ("error" in result)
    return yield* new InvalidConvexProject({ path: directory, message: result.error });
  const entries: Entry[] = [];
  if (result.component.hasConfig)
    entries.push({ module: "convex.config", file: result.component.definitionPath, node: false });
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
  const found = yield* findEntryPoints(directory);
  if (!isRoot && found.node.length)
    return yield* new InvalidConvexProject({
      path: directory,
      message: 'The "use node" directive is not supported in components.',
    });
  const names = new Set<string>();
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
      entries.push({ module: name, file, node: environment === "node" });
    }
  }
  return entries;
});

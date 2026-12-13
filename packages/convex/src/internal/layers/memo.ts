import { sha256 } from "alchemy/Util/sha256";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import { type AppSpec, isLocalSpec, type ModuleSpec } from "./modules.ts";

/**
 * An implementation can live in a sibling package outside the directory the resource
 * hashes. Include its source in the decision to push. Keep checkout paths
 * out of the hash, while leaving the real paths available to the bundler.
 */
export const moduleInputs = Effect.fn(function* (rootDir: string, app: AppSpec) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const root = yield* fs.realPath(rootDir);
  const source = <T extends { readonly main: string }>(entry: T) => {
    const main = path.relative(root, entry.main).split(path.sep).join("/");
    const portable = { ...entry, main };
    if (!main.startsWith("../") && !path.isAbsolute(main)) return Effect.succeed(portable);
    return fs.readFile(entry.main).pipe(
      Effect.flatMap(sha256),
      Effect.map((digest) => ({ ...portable, digest })),
    );
  };
  const moduleSource = (module: ModuleSpec) =>
    Effect.map(Effect.forEach(module.functions, source), (functions) => ({ ...module, functions }));
  return {
    ...app,
    modules: yield* Effect.forEach(app.modules, moduleSource),
    http: app.http === undefined ? undefined : yield* source(app.http),
    components: yield* Effect.forEach(app.components ?? [], (part) =>
      Effect.gen(function* () {
        if (!isLocalSpec(part)) return part;
        return { ...part, modules: yield* Effect.forEach(part.modules, moduleSource) };
      }),
    ),
  };
});

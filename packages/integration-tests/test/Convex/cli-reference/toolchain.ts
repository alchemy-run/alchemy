import { pathToFileURL } from "node:url";
import {
  findPackage,
  readPackageJson,
  resolveConvexPackage,
  cliRulesOf,
  type CliRules,
} from "@alchemy.run/convex/internal/bundle/toolchain";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as Path from "effect/Path";
import { type Esbuild, isEsbuild } from "./esbuild.ts";
/** The esbuild that the app's `convex` package depends on is missing or cannot load. */
export class EsbuildNotFound extends Data.TaggedError("EsbuildNotFound")<{
  readonly message: string;
  readonly convexDir: string;
}> {}

export interface Toolchain {
  readonly convexVersion: string;
  readonly rules: CliRules;
  readonly esbuild: Esbuild;
}

const loadEsbuild = Effect.fn(function* (convexDir: string) {
  const path = yield* Path.Path;
  const notFound = (reason: string) =>
    new EsbuildNotFound({
      convexDir,
      message: `Cannot load the esbuild that the convex package at ${convexDir} depends on: ${reason}. Install the project's dependencies again.`,
    });
  const esbuildDir = yield* findPackage("esbuild", convexDir);
  if (esbuildDir === undefined) return yield* notFound("it is not installed");
  const { main } = yield* readPackageJson(esbuildDir).pipe(
    Effect.mapError(() => notFound(`${esbuildDir} has no readable package.json`)),
  );
  const entry = path.join(esbuildDir, main ?? "index.js");
  const loaded: unknown = yield* Effect.tryPromise({
    try: () => import(pathToFileURL(entry).href),
    catch: (cause) => notFound(String(cause)),
  });
  if (isEsbuild(loaded)) return loaded;
  if (typeof loaded === "object" && loaded !== null && "default" in loaded) {
    if (isEsbuild(loaded.default)) return loaded.default;
  }
  return yield* notFound(`${entry} does not export the esbuild API`);
});

export const resolveToolchain = Effect.fn(function* (appDir: string) {
  const { version, convexDir } = yield* resolveConvexPackage(appDir);
  return {
    convexVersion: version,
    rules: cliRulesOf(version),
    esbuild: yield* loadEsbuild(convexDir),
  };
});

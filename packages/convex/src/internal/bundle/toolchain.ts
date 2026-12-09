import { pathToFileURL } from "node:url";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import { ConvexPackageNotFound, EsbuildNotFound, UnsupportedConvexVersion } from "./errors.ts";
import { type Esbuild, isEsbuild } from "./esbuild.ts";

/**
 * The `convex` versions that this builder takes: 1.48.0, the oldest version
 * whose CLI request was compared with the builder's, and every later 1.x.
 * The bundle is made with the app's own esbuild, and a test compares the
 * request with the CLI's for the version that this repository installs.
 */
export const SUPPORTED_CONVEX_VERSIONS = ">=1.48.0 <2.0.0";
const MIN_MINOR = 48;

const isSupported = (version: string) => {
  const match = /^1\.(\d+)\.\d+/.exec(version);
  return match !== null && Number(match[1]) >= MIN_MINOR;
};

/** The app's own `convex` package and the esbuild that its CLI runs. */
export interface Toolchain {
  readonly convexVersion: string;
  readonly esbuild: Esbuild;
}

const PackageJson = Schema.fromJsonString(
  Schema.Struct({ version: Schema.String, main: Schema.optional(Schema.String) }),
);

/** Node's lookup of `node_modules/<name>`, from `from` up to the root. Symbolic links are resolved. */
export const findPackage = Effect.fn(function* (name: string, from: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  let current = path.resolve(from);
  while (true) {
    if (path.basename(current) !== "node_modules") {
      const candidate = path.join(current, "node_modules", name);
      if (yield* fs.exists(path.join(candidate, "package.json"))) {
        return yield* fs.realPath(candidate);
      }
    }
    const parent = path.dirname(current);
    if (parent === current) return undefined;
    current = parent;
  }
});

const readPackageJson = Effect.fn(function* (packageDir: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const text = yield* fs.readFileString(path.join(packageDir, "package.json"));
  return yield* Schema.decodeEffect(PackageJson)(text);
});

/** The installed `convex` version that code in `appDir` imports. Fails for a version outside the supported range. */
export const resolveConvexPackage = Effect.fn(function* (appDir: string) {
  const convexDir = yield* findPackage("convex", appDir);
  if (convexDir === undefined) {
    return yield* new ConvexPackageNotFound({
      appDir,
      message: `No installed convex package found from ${appDir}. Add convex to that project's dependencies and install them.`,
    });
  }
  const { version } = yield* readPackageJson(convexDir).pipe(
    Effect.mapError(
      () =>
        new ConvexPackageNotFound({
          appDir,
          message: `The convex package at ${convexDir} has no readable package.json with a version.`,
        }),
    ),
  );
  if (!isSupported(version)) {
    return yield* new UnsupportedConvexVersion({
      version,
      supported: SUPPORTED_CONVEX_VERSIONS,
      message: `convex ${version} is installed in ${appDir}, but the push needs convex 1.48.0 or a later 1.x version (${SUPPORTED_CONVEX_VERSIONS}). Change the convex version of that project.`,
    });
  }
  return { convexDir, version };
});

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

/**
 * Finds the app's `convex` package, checks its version, and loads the esbuild
 * that this package depends on. That is the esbuild that the app's own
 * `convex` CLI runs, so the bundles are the ones that CLI makes.
 */
export const resolveToolchain = Effect.fn(function* (appDir: string) {
  const { convexDir, version } = yield* resolveConvexPackage(appDir);
  const esbuild = yield* loadEsbuild(convexDir);
  const toolchain: Toolchain = { convexVersion: version, esbuild };
  return toolchain;
});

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
 * The bundle is made with the app's own esbuild. The request was compared
 * with the CLI's for 1.48.0, 1.49.0 and 1.51.1, and a test compares it for
 * the version that this repository installs.
 */
export const SUPPORTED_CONVEX_VERSIONS = ">=1.48.0 <2.0.0";
const OLDEST_CONVEX_VERSION = "1.48.0";

/** The newest `convex` version whose CLI request was compared with the builder's. */
export const NEWEST_COMPARED_CONVEX_VERSION = "1.51.1";

/** One number for the three numbers of a version. A prerelease counts as its release. */
const rank = (version: string) => {
  const match = /^(\d+)\.(\d+)\.(\d+)/.exec(version);
  return match === null
    ? undefined
    : Number(match[1]) * 1e12 + Number(match[2]) * 1e6 + Number(match[3]);
};

/** Whether `version` is `floor` or a later version. */
export const isAtLeast = (version: string, floor: string): boolean => {
  const [actual, wanted] = [rank(version), rank(floor)];
  return actual !== undefined && wanted !== undefined && actual >= wanted;
};

const isSupported = (version: string) =>
  isAtLeast(version, OLDEST_CONVEX_VERSION) && !isAtLeast(version, "2.0.0");

/** What the CLI of a `convex` version does differently from the CLI of 1.48.0. */
export interface CliRules {
  /** From 1.51.0, `node.defaultMemoryMb` of `convex.json` goes in the request. */
  readonly nodeDefaultMemory: boolean;
  /** From 1.51.1, an import is of an external package when both have one real path. */
  readonly externalByRealPath: boolean;
}

/** The rules of the CLI of the app's `convex` version. */
export const cliRulesOf = (version: string): CliRules => ({
  nodeDefaultMemory: isAtLeast(version, "1.51.0"),
  externalByRealPath: isAtLeast(version, "1.51.1"),
});

/** The app's own `convex` package and the esbuild that its CLI runs. */
export interface Toolchain {
  readonly convexVersion: string;
  readonly rules: CliRules;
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
  if (!isAtLeast(NEWEST_COMPARED_CONVEX_VERSION, version)) {
    yield* Effect.logWarning(
      `convex ${version} is installed in ${appDir}. The push request was compared with the CLI up to convex ${NEWEST_COMPARED_CONVEX_VERSION}, and not with this version, so it can differ from the request of \`convex deploy\`.`,
    );
  }
  const esbuild = yield* loadEsbuild(convexDir);
  const toolchain: Toolchain = { convexVersion: version, rules: cliRulesOf(version), esbuild };
  return toolchain;
});

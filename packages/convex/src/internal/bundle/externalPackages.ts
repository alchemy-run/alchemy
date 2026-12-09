// Ported from convex 1.48.0, src/bundler/external.ts and src/bundler/index.ts (externalPackageVersions),
// with the comparison of real paths from 1.51.1.
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import { InvalidConvexProject } from "./errors.ts";

/** A package that the Node.js bundle leaves out, and that the server installs. */
export interface NodeDependency {
  readonly name: string;
  readonly version: string;
}

const Versions = Schema.optional(Schema.Record(Schema.String, Schema.String));

const AppPackageJson = Schema.fromJsonString(
  Schema.Struct({
    dependencies: Versions,
    devDependencies: Versions,
    peerDependencies: Versions,
    optionalDependencies: Versions,
  }),
);

const InstalledPackageJson = Schema.fromJsonString(
  Schema.Struct({
    version: Schema.String,
    peerDependencies: Versions,
    optionalDependencies: Versions,
  }),
);

/** The package name of an import path: `@scope/name/sub` gives `@scope/name`, `name/sub` gives `name`. */
export const packageNameOf = (importPath: string): string =>
  importPath
    .split("/")
    .slice(0, importPath.startsWith("@") ? 2 : 1)
    .join("/");

const BUNDLED_VERSION_PREFIXES = [
  "file:",
  "git+file://",
  "http://",
  "https://",
  "git://",
  "git+ssh://",
  "git+http://",
  "git+https://",
];

/**
 * Whether the server installs the package. `convex` is always bundled, and so
 * is a package whose `package.json` version is a file, git or http address.
 */
export const shouldMarkExternal = (
  packageName: string,
  packageJsonVersion: string,
  allowList: ReadonlyArray<string>,
): boolean =>
  packageName !== "convex" &&
  !BUNDLED_VERSION_PREFIXES.some((prefix) => packageJsonVersion.startsWith(prefix)) &&
  (allowList.includes(packageName) || allowList.includes("*"));

/** The nearest `package.json` from `appDir` upwards. The CLI does not look in the root folder. */
const findPackageJson = Effect.fn(function* (appDir: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  let current = appDir;
  while (path.dirname(current) !== current) {
    const candidate = path.join(current, "package.json");
    if (yield* fs.exists(candidate)) return candidate;
    current = path.dirname(current);
  }
  return yield* new InvalidConvexProject({
    path: appDir,
    message: `No package.json found from ${appDir}.`,
  });
});

/**
 * The installed packages that `convex.json` allows as external, by name, with
 * the folder `node_modules/<name>` next to the app's `package.json`.
 */
export const findExternalPackages = Effect.fn(function* (
  appDir: string,
  allowList: ReadonlyArray<string>,
  /** Exploration: stop for a listed package that cannot be external, where the CLI bundles it. */
  strict = false,
) {
  const externalPackages = new Map<string, string>();
  if (allowList.length === 0) return externalPackages;

  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const packageJsonPath = yield* findPackageJson(appDir);
  const packageJson = yield* fs.readFileString(packageJsonPath).pipe(
    Effect.flatMap(Schema.decodeEffect(AppPackageJson)),
    Effect.mapError(
      (cause) =>
        new InvalidConvexProject({
          path: packageJsonPath,
          message: `Cannot read ${packageJsonPath}: ${cause.message}`,
        }),
    ),
  );
  for (const dependencies of [
    packageJson.dependencies,
    packageJson.devDependencies,
    packageJson.peerDependencies,
    packageJson.optionalDependencies,
  ]) {
    for (const [name, version] of Object.entries(dependencies ?? {})) {
      if (externalPackages.has(name) || !shouldMarkExternal(name, version, allowList)) continue;
      const packagePath = path.join(path.dirname(packageJsonPath), "node_modules", name);
      if (yield* fs.exists(packagePath)) externalPackages.set(name, packagePath);
    }
  }
  // The CLI says nothing here, and bundles an import of such a package.
  const bundled = allowList.filter((name) => name !== "*" && !externalPackages.has(name));
  if (bundled.length > 0 && strict) {
    return yield* new InvalidConvexProject({
      path: packageJsonPath,
      message: `\`node.externalPackages\` lists ${bundled.join(", ")}, which cannot be left out of the bundle. A package is external only when ${packageJsonPath} lists it with a version from a registry, it is installed next to that file, and it is not convex.`,
    });
  }
  if (bundled.length > 0) {
    yield* Effect.logWarning(
      `\`node.externalPackages\` of convex.json lists ${bundled.join(", ")}, which the push does not leave out of the bundle. A package is external only when ${packageJsonPath} lists it with a version from a registry, it is installed next to that file, and it is not convex.`,
    );
  }
  return externalPackages;
});

/**
 * The folder that Node.js loads `packageName` from for a file in `resolveDir`:
 * the first `node_modules/<name>` on the way up. Symbolic links are not
 * resolved, so the result can be compared with {@link findExternalPackages}.
 */
export const resolveNodeModule = Effect.fn(function* (packageName: string, resolveDir: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  let current = resolveDir;
  while (true) {
    const nodeModules = path.join(current, "node_modules");
    const isDirectory = yield* fs.stat(nodeModules).pipe(
      Effect.map((info) => info.type === "Directory"),
      Effect.orElseSucceed(() => false),
    );
    if (isDirectory) {
      const candidate = path.join(nodeModules, packageName);
      if (yield* fs.exists(candidate)) return candidate;
    }
    const parent = path.dirname(current);
    if (parent === current) return undefined;
    current = parent;
  }
});

/**
 * Whether an import that resolves to the folder `resolved` is an import of
 * the external package in `packagePath`. The CLI compares the paths as they
 * are, and from convex 1.51.1 (`byRealPath`) with symbolic links resolved: a
 * package manager can link one installed package into several folders.
 */
export const isExternalPackage = Effect.fn(function* (
  packagePath: string,
  resolved: string,
  byRealPath: boolean,
) {
  if (!byRealPath) return packagePath === resolved;
  const fs = yield* FileSystem.FileSystem;
  const real = (folder: string) => fs.realPath(folder).pipe(Effect.orElseSucceed(() => folder));
  return (yield* real(packagePath)) === (yield* real(resolved));
});

/**
 * The exact installed version of each external package that the bundle
 * imports, and of their peer and optional dependencies that are external too.
 */
export const externalPackageVersions = Effect.fn(function* (
  externalPackages: ReadonlyMap<string, string>,
  imported: ReadonlySet<string>,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const queue = [...imported];
  const dependencies: Array<NodeDependency> = [];
  for (let index = 0; index < queue.length; index += 1) {
    const name = queue[index];
    const packagePath = name === undefined ? undefined : externalPackages.get(name);
    if (name === undefined || packagePath === undefined) continue;
    const packageJsonPath = path.join(packagePath, "package.json");
    const packageJson = yield* fs.readFileString(packageJsonPath).pipe(
      Effect.flatMap(Schema.decodeEffect(InstalledPackageJson)),
      Effect.mapError(
        () =>
          new InvalidConvexProject({
            path: packageJsonPath,
            message: `${packageJsonPath} is missing or has no version. Convex needs it to install the external package "${name}".`,
          }),
      ),
    );
    dependencies.push({ name, version: packageJson.version });
    for (const dependency of [
      ...Object.keys(packageJson.peerDependencies ?? {}),
      ...Object.keys(packageJson.optionalDependencies ?? {}),
    ]) {
      if (externalPackages.has(dependency) && !queue.includes(dependency)) queue.push(dependency);
    }
  }
  return dependencies;
});

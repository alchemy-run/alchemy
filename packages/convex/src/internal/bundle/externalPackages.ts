// Ported from convex 1.48.0, src/bundler/external.ts and src/bundler/index.ts (externalPackageVersions),
// with real-path comparisons from 1.51.1 and local package protocols from 1.51.2.
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as SemVerRange from "effect/SemVerRange";
import { InvalidConvexProject } from "./errors.ts";

/** A package that the Node.js bundle leaves out, and that the server installs. */
export interface NodeDependency {
  readonly name: string;
  readonly version: string;
}

// esbuild resolves external imports concurrently.
export const byPackageName = (a: NodeDependency, b: NodeDependency) =>
  a.name < b.name ? -1 : a.name > b.name ? 1 : 0;

const Versions = Schema.optional(Schema.Record(Schema.String, Schema.String));

const AppPackageJson = Schema.fromJsonString(
  Schema.Struct({
    dependencies: Versions,
    devDependencies: Versions,
    peerDependencies: Versions,
    optionalDependencies: Versions,
  }),
);

export const readAppPackageJson = Effect.fn(function* (packageJsonPath: string) {
  const fs = yield* FileSystem.FileSystem;
  return yield* fs.readFileString(packageJsonPath).pipe(
    Effect.flatMap(Schema.decodeEffect(AppPackageJson)),
    Effect.mapError(
      (cause) =>
        new InvalidConvexProject({
          path: packageJsonPath,
          message: `Cannot read ${packageJsonPath}: ${cause.message}`,
        }),
    ),
  );
});

const InstalledPackageJson = Schema.fromJsonString(
  Schema.Struct({
    name: Schema.String,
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

// Convex installs name@version from the registry. A fork, patch, alias or
// local package can have the same name and version but different code.
export const shouldMarkExternal = (
  packageName: string,
  packageJsonVersion: string,
  allowList: ReadonlyArray<string>,
): boolean =>
  packageName !== "convex" &&
  (allowList.includes(packageName) || allowList.includes("*")) &&
  Result.isSuccess(SemVerRange.parse(packageJsonVersion));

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
  source: string | ReadonlyArray<string>,
  allowList: ReadonlyArray<string>,
) {
  const externalPackages = new Map<string, string>();
  if (allowList.length === 0) return externalPackages;

  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  // Folder projects follow the CLI. For declarations, only Node action owners
  // can contribute external packages. A deployment has one installation per name.
  // A peer range must never override a fork or patch under the same name.
  const mustBundle = new Set<string>();
  const dirs = typeof source === "string" ? [source] : source;
  const manifests = new Set(yield* Effect.forEach(new Set(dirs), (dir) => findPackageJson(dir)));
  for (const packageJsonPath of manifests) {
    const packageJson = yield* readAppPackageJson(packageJsonPath);
    for (const dependencies of [
      packageJson.dependencies,
      packageJson.devDependencies,
      packageJson.peerDependencies,
      packageJson.optionalDependencies,
    ]) {
      for (const [name, version] of Object.entries(dependencies ?? {})) {
        if (mustBundle.has(name)) continue;
        if (!shouldMarkExternal(name, version, allowList)) {
          mustBundle.add(name);
          externalPackages.delete(name);
          continue;
        }
        const packagePath = path.join(path.dirname(packageJsonPath), "node_modules", name);
        if (!(yield* fs.exists(packagePath))) continue;
        const previous = externalPackages.get(name);
        if (
          previous &&
          previous !== packagePath &&
          !(yield* isExternalPackage(previous, packagePath))
        ) {
          return yield* new InvalidConvexProject({
            path: packageJsonPath,
            message: `Node actions resolve different installations of "${name}". Use the same installation or bundle the package.`,
          });
        }
        externalPackages.set(name, packagePath);
      }
    }
  }
  // The CLI says nothing here, and bundles an import of such a package.
  const bundled = allowList.filter((name) => name !== "*" && !externalPackages.has(name));
  if (bundled.length > 0 && typeof source !== "string") {
    return yield* new InvalidConvexProject({
      path: "node.externalPackages",
      message: `\`node.externalPackages\` lists ${bundled.join(", ")}, which cannot be left out of the bundle. Declare and install each package in a Node action's package.`,
    });
  }
  if (bundled.length > 0) {
    yield* Effect.logWarning(
      `\`node.externalPackages\` of convex.json lists ${bundled.join(", ")}, which the push does not leave out of the bundle. A package must be installed next to its package.json, listed with a semantic version or range and cannot be convex.`,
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
    const candidate = path.join(current, "node_modules", packageName);
    if (yield* fs.exists(candidate)) return candidate;
    const parent = path.dirname(current);
    if (parent === current) return undefined;
    current = parent;
  }
});

/** Package managers can link one installed package into several folders. */
export const isExternalPackage = Effect.fn(function* (packagePath: string, resolved: string) {
  const fs = yield* FileSystem.FileSystem;
  return (yield* fs.realPath(packagePath)) === (yield* fs.realPath(resolved));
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
            message: `${packageJsonPath} must contain a package name and version. Convex needs it to install the external package "${name}".`,
          }),
      ),
    );
    if (packageJson.name !== name) {
      return yield* new InvalidConvexProject({
        path: packageJsonPath,
        message: `The installed package is "${packageJson.name}", but Convex would install "${name}". Bundle it or install it under its own name.`,
      });
    }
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

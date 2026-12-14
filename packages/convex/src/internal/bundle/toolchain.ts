import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as SemVer from "effect/SemVer";
import * as SemVerRange from "effect/SemVerRange";
import { ConvexPackageNotFound, UnsupportedConvexVersion } from "./errors.ts";

const supported = "^1.51.2";
const range = SemVerRange.parseUnsafe(supported);

const PackageJson = Schema.fromJsonString(Schema.Struct({ version: Schema.String }));

/** Node's lookup of `node_modules/<name>`, from `from` up to the root. Symbolic links are resolved. */
const findPackage = Effect.fn(function* (name: string, from: string) {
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
  const parsed = Result.getOrUndefined(SemVer.parse(version));
  if (parsed === undefined || !SemVerRange.matches(range, parsed)) {
    return yield* new UnsupportedConvexVersion({
      version,
      supported,
      message: `convex ${version} is installed in ${appDir}, but the push requires convex@${supported}. Update the project dependency.`,
    });
  }
  return { convexDir, version };
});

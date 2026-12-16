import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as SemVer from "effect/SemVer";
import * as SemVerRange from "effect/SemVerRange";
import { ConvexPackageNotFound, UnsupportedConvexVersion } from "./errors.ts";
import { resolveNodeModule } from "./externalPackages.ts";

const supported = "^1.51.2";
const range = SemVerRange.parseUnsafe(supported);

const PackageJson = Schema.fromJsonString(Schema.Struct({ version: Schema.String }));

/** The installed `convex` version that code in `appDir` imports. Fails for a version outside the supported range. */
export const resolveConvexPackage = Effect.fn(function* (appDir: string) {
  const manifest = yield* resolveNodeModule("convex/package.json", appDir);
  if (manifest === undefined) {
    return yield* new ConvexPackageNotFound({
      appDir,
      message: `No installed convex package found from ${appDir}. Add convex to that project's dependencies and install them.`,
    });
  }
  const fs = yield* FileSystem.FileSystem;
  const { version } = yield* fs.readFileString(manifest).pipe(
    Effect.flatMap(Schema.decodeEffect(PackageJson)),
    Effect.mapError(
      () =>
        new ConvexPackageNotFound({
          appDir,
          message: `Could not read the convex version from ${manifest}.`,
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
  return { version };
});

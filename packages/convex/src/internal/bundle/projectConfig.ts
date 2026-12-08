// Ported from convex 1.48.0, src/cli/lib/config.ts (readProjectConfig, configFilepath).
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import { InvalidConvexProject } from "./errors.ts";

/** The `convex.json` options that change the push request. */
export interface ProjectConfig {
  /** The functions folder as written in `convex.json`. The request carries it unchanged. */
  readonly functions: string;
  readonly externalPackages: ReadonlyArray<string>;
  readonly nodeVersion: string | undefined;
  readonly includeSourcesContent: boolean;
}

const DEFAULT_FUNCTIONS = "convex/";

const ConvexJson = Schema.fromJsonString(
  Schema.Struct({
    functions: Schema.optional(Schema.String),
    node: Schema.optional(
      Schema.Struct({
        externalPackages: Schema.String.pipe(Schema.Array, Schema.optional),
        nodeVersion: Schema.optional(Schema.String),
      }),
    ),
    bundler: Schema.optional(
      Schema.Struct({ includeSourcesContent: Schema.optional(Schema.Boolean) }),
    ),
  }),
);

const Dependencies = Schema.optional(Schema.Record(Schema.String, Schema.Unknown));

const PackageJson = Schema.fromJsonString(
  Schema.Struct({ dependencies: Dependencies, devDependencies: Dependencies }),
);

/** Reads `convex.json` in `appDir`, with the CLI's defaults when the file or an option is absent. */
export const readProjectConfig = Effect.fn(function* (appDir: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const configPath = path.join(appDir, "convex.json");

  if (!(yield* fs.exists(configPath))) {
    const packageJsonPath = path.join(appDir, "package.json");
    const packages = yield* fs.readFileString(packageJsonPath).pipe(
      Effect.flatMap(Schema.decodeEffect(PackageJson)),
      Effect.mapError(
        (cause) =>
          new InvalidConvexProject({
            path: packageJsonPath,
            message: `Cannot read ${packageJsonPath}: ${cause.message}`,
          }),
      ),
    );
    // create-react-app refuses imports from outside `src/`.
    const createReactApp =
      "react-scripts" in { ...packages.dependencies, ...packages.devDependencies };
    const config: ProjectConfig = {
      functions: createReactApp ? `src/${DEFAULT_FUNCTIONS}` : DEFAULT_FUNCTIONS,
      externalPackages: [],
      nodeVersion: undefined,
      includeSourcesContent: false,
    };
    return config;
  }

  const wrongPath = path.join(appDir, "src", "convex.json");
  if (yield* fs.exists(wrongPath)) {
    return yield* new InvalidConvexProject({
      path: wrongPath,
      message: `Both ${configPath} and ${wrongPath} exist. Remove ${wrongPath}.`,
    });
  }
  const json = yield* fs.readFileString(configPath).pipe(
    Effect.flatMap(Schema.decodeEffect(ConvexJson)),
    Effect.mapError(
      (cause) =>
        new InvalidConvexProject({
          path: configPath,
          message: `Cannot read ${configPath}: ${cause.message}`,
        }),
    ),
  );
  const config: ProjectConfig = {
    functions: json.functions ?? DEFAULT_FUNCTIONS,
    externalPackages: json.node?.externalPackages ?? [],
    nodeVersion: json.node?.nodeVersion,
    includeSourcesContent: json.bundler?.includeSourcesContent ?? false,
  };
  return config;
});

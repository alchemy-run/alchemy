// Ported from convex 1.48.0, src/cli/lib/config.ts (readProjectConfig, configFilepath),
// with `node.defaultMemoryMb` from 1.51.0.
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import { InvalidConvexProject } from "./errors.ts";
import type { CliRules } from "./toolchain.ts";

/** The `convex.json` options that change the push request. */
export interface ProjectConfig {
  /** The functions folder as written in `convex.json`. The request carries it unchanged. */
  readonly functions: string;
  readonly externalPackages: ReadonlyArray<string>;
  readonly nodeVersion: string | undefined;
  /** `node.defaultMemoryMb`. Always absent for a CLI that does not know the option. */
  readonly nodeDefaultMemoryMb: number | undefined;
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
        // Checked below, by the rules of the app's CLI.
        defaultMemoryMb: Schema.optional(Schema.Unknown),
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

const isInteger = (value: unknown): value is number =>
  typeof value === "number" && Number.isInteger(value);

/**
 * Reads `convex.json` in `appDir`, with the CLI's defaults when the file or an
 * option is absent. `rules` are the ones of the app's `convex` version.
 */
export const readProjectConfig = Effect.fn(function* (
  appDir: string,
  rules: Pick<CliRules, "nodeDefaultMemory">,
) {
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
      nodeDefaultMemoryMb: undefined,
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
  // A CLI before 1.51.0 takes any value as an unknown key, and sends nothing.
  const memory = rules.nodeDefaultMemory ? json.node?.defaultMemoryMb : undefined;
  if (memory !== undefined && !isInteger(memory)) {
    return yield* new InvalidConvexProject({
      path: configPath,
      message: `\`node.defaultMemoryMb\` in ${configPath} must be an integer.`,
    });
  }
  const config: ProjectConfig = {
    functions: json.functions ?? DEFAULT_FUNCTIONS,
    externalPackages: json.node?.externalPackages ?? [],
    nodeVersion: json.node?.nodeVersion,
    nodeDefaultMemoryMb: memory,
    includeSourcesContent: json.bundler?.includeSourcesContent ?? false,
  };
  return config;
});

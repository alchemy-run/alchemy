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

// The keys that the builder reads are the fields below. The key lists are the
// ones of the CLI's config schema, from convex 1.48.0 to 1.51.1.
const NODE_FIELDS = {
  externalPackages: Schema.String.pipe(Schema.Array, Schema.optional),
  nodeVersion: Schema.optional(Schema.String),
  // Checked in `readProjectConfig`, by the rules of the app's CLI.
  defaultMemoryMb: Schema.optional(Schema.Unknown),
};

const BUNDLER_FIELDS = { includeSourcesContent: Schema.optional(Schema.Boolean) };

const FIELDS = {
  functions: Schema.optional(Schema.String),
  node: Schema.optional(Schema.Struct(NODE_FIELDS)),
  bundler: Schema.optional(Schema.Struct(BUNDLER_FIELDS)),
};

const ConvexJson = Schema.Struct(FIELDS);

const SECTION_KEYS: Readonly<Record<string, ReadonlyArray<string>>> = {
  node: Object.keys(NODE_FIELDS),
  bundler: Object.keys(BUNDLER_FIELDS),
};

/** The top-level keys that the builder leaves alone on purpose: a push does not need them. */
const IGNORED_KEYS: ReadonlyArray<string> = [
  // For editors.
  "$schema",
  // This resource generates no code.
  "codegen",
  "generateCommonJSApi",
  // This resource does not check types.
  "typescriptCompiler",
  // Preferences for the AI files that the CLI writes in development.
  "aiFiles",
  // WorkOS AuthKit is not set up here. A warning says so.
  "authKit",
  // Deprecated. The CLI does nothing with them.
  "project",
  "team",
  "prodUrl",
];

const isObject = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/**
 * The keys of a `convex.json` that the builder neither reads nor ignores on
 * purpose, with `node.` or `bundler.` before a key inside those objects.
 */
export const unknownConfigKeys = (
  json: Readonly<Record<string, unknown>>,
): ReadonlyArray<string> => [
  ...Object.keys(json).filter(
    (key) => !Object.keys(FIELDS).includes(key) && !IGNORED_KEYS.includes(key),
  ),
  ...Object.entries(SECTION_KEYS).flatMap(([section, known]) => {
    const value = json[section];
    return isObject(value)
      ? Object.keys(value)
          .filter((key) => !known.includes(key))
          .map((key) => `${section}.${key}`)
      : [];
  }),
];

const Json = Schema.fromJsonString(Schema.Unknown);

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
  const invalid = (message: string) => new InvalidConvexProject({ path: configPath, message });
  const unreadable = (cause: { readonly message: string }) =>
    invalid(`Cannot read ${configPath}: ${cause.message}`);
  const raw = yield* fs
    .readFileString(configPath)
    .pipe(Effect.flatMap(Schema.decodeEffect(Json)), Effect.mapError(unreadable));
  if (!isObject(raw)) return yield* invalid(`${configPath} must hold an object.`);
  // The CLI warns and goes on. Here an option that is not read could change
  // the push without a sign, so the build stops.
  const unknown = unknownConfigKeys(raw);
  if (unknown.length > 0) {
    return yield* invalid(
      `${configPath} has ${unknown.map((key) => `\`${key}\``).join(", ")}, which this builder does not know, so the push could differ from \`convex deploy\`. Remove the ${unknown.length === 1 ? "key" : "keys"}, or use a version of this package that knows ${unknown.length === 1 ? "it" : "them"}.`,
    );
  }
  const json = yield* Schema.decodeEffect(ConvexJson)(raw).pipe(Effect.mapError(unreadable));
  if ("authKit" in raw) {
    yield* Effect.logWarning(
      `${configPath} has \`authKit\`, which this push does not act on: it sets up no WorkOS AuthKit environment and none of its variables on the deployment. Set those variables by other means.`,
    );
  }
  // A CLI before 1.51.0 takes any value as an unknown key, and sends nothing.
  if (!rules.nodeDefaultMemory && json.node?.defaultMemoryMb !== undefined) {
    yield* Effect.logWarning(
      `\`node.defaultMemoryMb\` in ${configPath} is not sent: the CLI of the app's convex version does not know it. It needs convex 1.51.0 or later.`,
    );
  }
  const memory = rules.nodeDefaultMemory ? json.node?.defaultMemoryMb : undefined;
  if (memory !== undefined && !isInteger(memory)) {
    return yield* invalid(`\`node.defaultMemoryMb\` in ${configPath} must be an integer.`);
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

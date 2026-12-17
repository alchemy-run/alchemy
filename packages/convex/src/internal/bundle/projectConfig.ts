// Alchemy modifications are licensed under Apache-2.0.
// This file includes third-party code; see /THIRD_PARTY_LICENSES.md.
// Ported from convex 1.48.0, src/cli/lib/config.ts (readProjectConfig, configFilepath),
// with `node.defaultMemoryMb` from 1.51.0.
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import { InvalidConvexProject } from "./errors.ts";
import { readAppPackageJson } from "./externalPackages.ts";

export const DEFAULT_FUNCTIONS = "convex/";

const Ignored = Schema.optional(Schema.Unknown);

const AuthKitSettings = Schema.Struct({
  /** Where users may return after they sign in. */
  redirectUris: Schema.String.pipe(Schema.Array, Schema.optional),
  /** Where users go after they sign out. */
  appHomepageUrl: Schema.optional(Schema.String),
  /** The sites whose pages may call WorkOS from a browser. */
  corsOrigins: Schema.String.pipe(Schema.Array, Schema.optional),
});

/** What to add to the app's WorkOS AuthKit environment before a push. */
export type AuthKitSettings = typeof AuthKitSettings.Type;

const AuthKitSection = Schema.Struct({
  configure: Schema.optional(Schema.Union([Schema.Literal(false), AuthKitSettings])),
  // Only for an environment that the CLI creates for a person who is signed in.
  environmentType: Ignored,
  // For the .env.local file that the CLI writes in development.
  localEnvVars: Ignored,
}).pipe(Schema.optional);

// The keys of the CLI's config schema, from convex 1.48.0 to 1.51.1.
const ConvexJson = Schema.Struct({
  functions: Schema.optional(Schema.String),
  node: Schema.optional(
    Schema.Struct({
      /** Node dependencies to install separately. "*" selects every eligible package. */
      externalPackages: Schema.String.pipe(Schema.Array, Schema.optional),
      /** The version of Node.js for actions, such as "22". */
      nodeVersion: Schema.optional(Schema.String),
      /** The memory of a Node.js action, in megabytes. */
      defaultMemoryMb: Schema.optional(Schema.Int),
    }),
  ),
  bundler: Schema.optional(
    Schema.Struct({
      /** Include source text in source maps. */
      includeSourcesContent: Schema.optional(Schema.Boolean),
    }),
  ),
  // For editors.
  $schema: Ignored,
  // This resource generates no code.
  codegen: Ignored,
  generateCommonJSApi: Ignored,
  // This resource does not check types.
  typescriptCompiler: Ignored,
  // Preferences for the AI files that the CLI writes in development.
  aiFiles: Ignored,
  authKit: Schema.optional(
    Schema.Struct({ dev: AuthKitSection, preview: AuthKitSection, prod: AuthKitSection }),
  ),
  // Deprecated. The CLI does nothing with them.
  project: Ignored,
  team: Ignored,
  prodUrl: Ignored,
});

/** Options shared by convex.json and declared apps. */
export type BuildOptions = Pick<typeof ConvexJson.Type, "node" | "bundler">;

/** Read `convex.json` as written. Undefined when the project has none. */
const readConvexJson = Effect.fn(function* (appDir: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const configPath = path.join(appDir, "convex.json");
  if (!(yield* fs.exists(configPath))) return undefined;
  const unreadable = (cause: { readonly message: string }) =>
    new InvalidConvexProject({
      path: configPath,
      message: `Cannot read ${configPath}: ${cause.message}`,
    });
  const text = yield* fs.readFileString(configPath).pipe(Effect.mapError(unreadable));
  const decode = Schema.decodeEffect(Schema.fromJsonString(ConvexJson));
  const json = yield* decode(text).pipe(Effect.mapError(unreadable));
  return { configPath, json, strict: decode(text, { errors: "all", onExcessProperty: "error" }) };
});

/** The `authKit` object of `convex.json`: one section for each type of deployment. */
export const readAuthKit = (appDir: string) =>
  readConvexJson(appDir).pipe(Effect.map((config) => config?.json.authKit));

/** Read `convex.json` and apply the CLI's default functions folder. */
export const readProjectConfig = Effect.fn(function* (appDir: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const configPath = path.join(appDir, "convex.json");

  // Like the CLI's ensureHasConvexDependency, check this package even when
  // Node can find a hoisted installation and convex.json sets the folder.
  const packagePath = path.join(appDir, "package.json");
  const packages = yield* readAppPackageJson(packagePath);
  const dependencies = { ...packages.dependencies, ...packages.devDependencies };
  if (!("convex" in dependencies) && packages.peerDependencies?.convex === undefined) {
    return yield* new InvalidConvexProject({
      path: packagePath,
      message: `${packagePath} must declare convex in dependencies, devDependencies or peerDependencies. Check rootDir.`,
    });
  }

  const config = yield* readConvexJson(appDir);
  if (!config) {
    // create-react-app refuses imports from outside `src/`.
    const createReactApp = "react-scripts" in dependencies;
    return { functions: createReactApp ? `src/${DEFAULT_FUNCTIONS}` : DEFAULT_FUNCTIONS };
  }

  const wrongPath = path.join(appDir, "src", "convex.json");
  if (yield* fs.exists(wrongPath)) {
    return yield* new InvalidConvexProject({
      path: wrongPath,
      message: `Both ${configPath} and ${wrongPath} exist. Remove ${wrongPath}.`,
    });
  }
  // The CLI also warns about a key that it does not know, and goes on.
  yield* config.strict.pipe(
    Effect.catch((cause) =>
      Effect.logWarning(`${configPath} has keys that this push does not use. ${cause.message}`),
    ),
  );
  return { ...config.json, functions: config.json.functions ?? DEFAULT_FUNCTIONS };
});

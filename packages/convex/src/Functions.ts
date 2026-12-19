import { randomBytes } from "node:crypto";
import * as management from "@distilled.cloud/convex/management";
import * as Artifacts from "alchemy/Artifacts";
import { hashDirectory, type MemoOptions } from "alchemy/Command/Memo";
import { type Declared, resolveDeclarations } from "alchemy/Declared";
import { isResolved } from "alchemy/Diff";
import type { Input, InputProps } from "alchemy/Input";
import * as Output from "alchemy/Output";
import * as Provider from "alchemy/Provider";
import { Resource, type ResourceClass } from "alchemy/Resource";
import {
  type BaseRuntimeContext,
  packEnvValueKeepRedacted,
  RuntimeContext,
  sanitizeKey,
} from "alchemy/RuntimeContext";
import { Stack } from "alchemy/Stack";
import { State } from "alchemy/State/State";
import { unwrapRedacted } from "alchemy/Util/data";
import { isPathWithin } from "alchemy/Util/isPathWithin";
import { initialCwd } from "alchemy/Util/Node";
import { hashInput } from "alchemy/Util/sha256";
import type { AuthConfig } from "convex/server";
import { isArray } from "effect/Array";
import * as Clock from "effect/Clock";
import type { ConfigError } from "effect/Config";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Context from "effect/Context";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Redacted from "effect/Redacted";
import type * as Scope from "effect/Scope";
import type { AnyComponent } from "./Component.ts";
import { fromDeployment } from "./Credentials.ts";
import type { CronJob } from "./CronJob.ts";
import type { ServedHttp } from "./Http.ts";
import { adoptionAllowed } from "./internal/adopt.ts";
import { fillBuildEnv, setUpAuthKit } from "./internal/authKit.ts";
import { InvalidConvexProject } from "./internal/bundle/errors.ts";
import { byPackageName } from "./internal/bundle/externalPackages.ts";
import {
  type AuthKitSettings,
  type BuildOptions,
  type ProjectJson,
  readConvexJson,
  readProjectConfig,
} from "./internal/bundle/projectConfig.ts";
import { buildPushRequest } from "./internal/bundle/pushRequest.ts";
import { GONE, onDeployment } from "./internal/deployment.ts";
import {
  checkedRemovals,
  type EnvChange,
  envHash,
  hashEnvValues,
  planEnvSync,
  readEnv,
  removedEnvNames,
  resolveEnv,
  writeEnv,
} from "./internal/env.ts";
import {
  type AppSpec,
  type ComponentSpec,
  describeModules,
  mountPath,
} from "./internal/layers/modules.ts";
import { pushCode, type PushTarget } from "./internal/push.ts";
import { createOnce } from "./internal/retry.ts";
import type { Providers } from "./Providers.ts";
import {
  type DeclarationServices,
  type DeclarationsOf,
  type FunctionEntry,
  FunctionSource,
  isServedFunction,
  type ServedFunction,
} from "./Serve.ts";
import type { SchemaInput } from "./Table.ts";

export { AuthKitSetupFailed } from "./internal/authKit.ts";
export {
  ConvexPackageNotFound,
  GeneratedCodeMissing,
  InvalidConvexProject,
  UnsupportedConvexVersion,
} from "./internal/bundle/errors.ts";
export { ConcurrentPush } from "./internal/env.ts";
export { CodePushFailed, PushOutcomeUnknown, SchemaValidationFailed } from "./internal/push.ts";
export {
  LargeIndexBackfill,
  LargeIndexDeletion,
  StagedValidatorDeletion,
} from "./internal/schemaChecks.ts";

/** How long the key minted for one push works. Long enough for a slow push with index backfills. */
export const PUSH_KEY_LIFETIME_MS = 2 * 60 * 60 * 1000;

/** What one deploy needs: the push, and reading and writing variables. */
const PUSH_ACTIONS = ["deployment:deploy", "deployment:env:view", "deployment:env:write"];

/** A variable in `env` already holds another value that this resource never set. */
export class VariablesOwnedBySomeoneElse extends Data.TaggedError("VariablesOwnedBySomeoneElse")<{
  readonly message: string;
  readonly url: string;
  readonly names: ReadonlyArray<string>;
}> {}

export type FunctionsTarget =
  | {
      /** The Convex Cloud deployment to push to. */
      deployment: { deploymentName: string; url: string };
      backend?: never;
    }
  | {
      /** The self-hosted backend to push to. */
      backend: {
        url: string;
        adminKey: Redacted.Redacted<string>;
        /** Change this when the backend's data starts over to push again with fresh variable ownership. */
        dataRevision?: string;
      };
      deployment?: never;
    };

export type FunctionsProps = FunctionsTarget &
  PushOptions & {
    /** Folder holding the app's `convex/` directory and a `package.json` listing `convex`. */
    rootDir: string;
  };

type PushOptions = {
  /**
   * Environment variables for the deployment. New and changed values are set
   * before the push, because `auth.config.ts` may read them. After a successful
   * push, Alchemy deletes dropped variables only if their values still match
   * what it set. It leaves unlisted variables set by hand alone.
   */
  env?: Record<string, string | Redacted.Redacted<string>>;
  /**
   * Use false to always push. By default Alchemy compares the built request.
   * File patterns compare those files instead.
   * @default true
   */
  memo?: MemoOptions | boolean;
  /**
   * Push when it drops an index of a table with 100,000 documents or more,
   * or adds one that is not staged to such a table. Without it the deploy
   * fails before the push, as `convex deploy` does without
   * `--skip-large-indexes-check`.
   * @default false
   */
  skipLargeIndexesCheck?: boolean;
  /**
   * Push when it discards the validation of a staged validator. Without it
   * the deploy fails before the push, as `convex deploy` does without
   * `--allow-unstaging-schema`.
   * @default false
   */
  allowUnstagingSchema?: boolean;
};

// Normalize both declaration styles to plain resource props.
type ProviderProps = FunctionsTarget &
  PushOptions &
  (
    | { rootDir: string; app?: never; authKit?: never }
    | { app: AppSpec; rootDir?: never; authKit?: AuthKitSettings }
  ) & {
    boundEnv?: PushOptions["env"];
  };

export interface FunctionsAttributes {
  /** The URL the functions were pushed to. */
  url: string;
  /** The variables this resource set, which are the only ones it deletes. */
  envNames: string[];
  /** Changes when a watched file, a variable, the target or its data revision does. */
  hash: string;
  /** Keys the variable part of `hash`, so the hash reveals no value. */
  salt: Redacted.Redacted<string>;
}

interface FunctionsState extends FunctionsAttributes {
  /** Null means no revision. Older state recorded only the URL origin. */
  dataRevision?: string | null;
  /** Per-name checks survive deferred cleanup and destroy after an interrupted update. */
  envHashes?: Record<string, string>;
  /** The last successful declaration's mounts, null for a folder, absent in older state. */
  componentNames?: string[] | null;
}

/**
 * A file that the app imports and another resource makes from the deployed
 * functions, such as the manifest of an upload. Bind it with
 * `functions.bind(id, file)`.
 */
export interface GeneratedFile {
  /**
   * The file, from `rootDir` or the folder that Alchemy runs from. The app
   * imports it by a relative path. Alchemy never writes it: the build takes
   * its text from the binding.
   */
  path: string;
  /** The text of the file until its resource has made it. The first push of a new app has it. */
  placeholder: string;
  /** The revision this deploy needs. The stack must know it before the resource runs. */
  revision: string;
  /** What the resource made. The same revision must always give the same contents. */
  made?: { revision: string; contents: string };
}

export type Functions = Resource<
  "Convex.Functions",
  ProviderProps,
  FunctionsAttributes,
  GeneratedFile,
  Providers
>;

type Bound = ReadonlyArray<{ data: GeneratedFile }>;

/** The generated files of a push, each with the text to build with. */
const generatedFiles = (bindings: Bound) =>
  bindings.map(({ data: { path, placeholder, revision, made } }) => ({
    path,
    text: made?.revision === revision ? made.contents : placeholder,
  }));

/** A file is still the one of an earlier deploy: its resource has yet to run. */
const waitsForFile = (bindings: Bound) =>
  bindings.some(({ data: { revision, made } }) => made && made.revision !== revision);

type FolderFunctions = Functions & { Props: FunctionsProps };

const FunctionsResource = Resource<Functions>("Convex.Functions");

// Keep the resource members and replace both call signatures. Only the provider
// can accept the serialized app as input, including when an Effect supplies it.
type FunctionsClass = Omit<ResourceClass<Functions>, never> & {
  (id: string, props: Folder): Effect.Effect<FolderFunctions, never, Providers>;
  <R>(
    id: string,
    props: Effect.Effect<Folder, never, R>,
  ): Effect.Effect<FolderFunctions, never, Providers | R>;
  <const Fns extends ReadonlyArray<ServedFunction>, R>(
    id: string,
    props: Effect.Effect<FunctionsDeclaration<Fns>, never, R>,
  ): Effect.Effect<Functions, never, Providers | R>;
  <const Fns extends ReadonlyArray<ServedFunction> = readonly []>(
    id: string,
    props: FunctionsDeclaration<Fns>,
  ): Effect.Effect<Functions, never, Providers>;
};

/**
 * Sets a deployment's environment variables, then bundles and pushes its
 * Convex functions. Skips the push when nothing changed.
 *
 * Alchemy bundles the installed `convex` runtime and the app with esbuild.
 * The deploy runs no Convex CLI command.
 *
 * @see https://docs.convex.dev/production/hosting
 *
 * ### Push a Convex Project
 * **Example:** Push to a Convex Cloud deployment
 * ```typescript
 * yield* Convex.Functions("Functions", {
 *   deployment: prod,
 *   rootDir: "./packages/backend",
 *   env: { RESEND_API_KEY: resendKey },
 * });
 * ```
 *
 * The push goes to the URL of `deployment` or `backend` and nowhere else. A
 * `CONVEX_*` variable, a Convex login or `.env.local` on the deploying
 * machine has no effect on it.
 *
 * The push differs from `convex deploy` in these points:
 * - It does not generate code. If the app imports from `convex/_generated`,
 *   run `convex codegen` before the deploy, or the push fails with
 *   `GeneratedCodeMissing`.
 * - It does not check types.
 * - It does not create a WorkOS AuthKit environment. Set `WORKOS_CLIENT_ID`
 *   and `WORKOS_API_KEY` in `env`, and the push adds the addresses that
 *   `authKit` in `convex.json` lists.
 * - It sends all modules in one plain JSON request.
 *
 * It needs `convex` 1.51.2 or a later stable 1.x version, or it fails with
 * `UnsupportedConvexVersion`. Generated entries use the provider’s Convex peer. Alchemy
 * pins esbuild to the version used by the Convex CLI in the integration tests.
 *
 * ### Environment Variables
 * A Layer constructor reads `Config` on the deploying machine. Alchemy
 * rejects names set by both a Layer and `env`. To read a value supplied
 * through `env`, read it in the handler.
 *
 * New and changed values are set before the push, because `auth.config.ts`
 * may read them. Alchemy deletes dropped names after a successful push.
 * If you edit a value in the dashboard before dropping it, Alchemy warns,
 * keeps your edit and stops managing the name. If Convex refuses the push, Alchemy restores the
 * previous values only where the deployment still holds the values Alchemy wrote.
 * The check and the restore are separate requests. Avoid concurrent deploys to the same target.
 *
 * **Example:** Pass a secret
 * ```typescript
 * const secret = yield* Config.Redacted("RESEND_API_KEY");
 * yield* Convex.Functions("Functions", {
 *   deployment,
 *   rootDir: ".",
 *   env: { RESEND_API_KEY: secret },
 * });
 * ```
 *
 * ### Files Made During the Deploy
 * Another resource can make a file that the app imports, and need the
 * deployed functions to make it: an upload that goes through the app's own
 * functions and returns a manifest, for example. Give that resource an output
 * of the functions, and bind its file to them. Each now needs the other, so
 * Alchemy orders the steps. A new app is pushed with `placeholder`, the
 * resource runs, and a second push carries its file. Later deploys push once:
 * the push waits until the resource has made the file of `revision`. The
 * resource returns no file while the functions it needs are not live.
 *
 * Alchemy does not write the file. The build gives its text to the import, so
 * the app imports it by a relative path, and a copy on disk is not read.
 *
 * **Example:** Import a manifest that an upload returns
 * ```typescript
 * const functions = yield* Convex.Functions("Functions", { deployment, rootDir: "." });
 * const upload = yield* Upload("Upload", {
 *   url: functions.url,
 *   // Runs the upload again after each push.
 *   pushed: functions.hash,
 *   revision,
 * });
 * yield* functions.bind("Manifest", {
 *   path: "convex/manifest.js",
 *   placeholder: "export default null;\n",
 *   revision,
 *   made: upload.manifest,
 * });
 * ```
 *
 * ### Failed Pushes <!-- api-prose -->
 * If the initial variable write loses its reply or schema validation fails,
 * Alchemy restores only values that still match its attempted write.
 * After starting a push, Alchemy checks the managed values again. On
 * `ConcurrentPush` another writer may have changed them. Alchemy leaves
 * them in place. Check them before deploying again.
 * If the final commit gets no clear answer, the deploy fails with
 * `PushOutcomeUnknown`. The new code may be live, so the variables stay
 * as they are. Retry the same revision with the same variables before reverting.
 * If the push succeeds but Convex refuses to remove a variable, the deploy
 * succeeds with a warning. Alchemy retries cleanup on the next deploy.
 *
 * When upgrading from the CLI provider, deploy once before removing Functions.
 * Until that deploy succeeds, destroy leaves old variables in place because
 * older state lacks the per-variable hashes needed to verify them.
 *
 * ### Checks Before the Push
 * As `convex deploy` without a terminal, the deploy stops before the push
 * when the push drops an index of a table with 100,000 documents or more
 * (`LargeIndexDeletion`), adds an index that is not staged to such a table
 * and would wait for its backfill (`LargeIndexBackfill`), or discards the
 * validation of a staged validator (`StagedValidatorDeletion`).
 *
 * If Convex cannot evaluate the schema, Alchemy stops before pushing.
 * Only setting both `skipLargeIndexesCheck` and `allowUnstagingSchema` to
 * `true` skips evaluation.
 *
 * **Example:** Allow a push that changes indexes of large tables
 * ```typescript
 * yield* Convex.Functions("Functions", {
 *   deployment,
 *   rootDir: ".",
 *   skipLargeIndexesCheck: true,
 * });
 * ```
 *
 * **Example:** Allow a push that discards staged validation
 * ```typescript
 * yield* Convex.Functions("Functions", {
 *   deployment,
 *   rootDir: ".",
 *   allowUnstagingSchema: true,
 * });
 * ```
 *
 * ### Variables Set by Hand
 * A name in `env` that already holds a different value, set by someone else,
 * fails the deploy with `VariablesOwnedBySomeoneElse`. A value the deployment
 * took from its project's defaults doesn't count. A variable set by hand and
 * never listed is left alone.
 *
 * **Example:** Take over a variable set in the dashboard
 * ```typescript
 * yield* Convex.Functions("Functions", {
 *   deployment,
 *   rootDir: ".",
 *   env: { AUTH_DOMAIN: "https://accounts.google.com" },
 * }).pipe(adopt(true));
 * ```
 *
 * ### Credentials <!-- api-prose -->
 * On Convex Cloud each push makes a deploy key that can only push and manage
 * variables, expires after two hours, and is deleted once the push ends. No
 * key is kept in state. A self-hosted backend uses its admin key.
 *
 * ### Deciding When to Push
 * A change to the target or a variable triggers a push. Alchemy compares the
 * built request, including imports, unless `memo` lists file patterns.
 *
 * **Example:** Watch only some files
 * ```typescript
 * yield* Convex.Functions("Functions", {
 *   deployment,
 *   rootDir: ".",
 *   memo: { include: ["convex/**", "package.json"] },
 * });
 * ```
 *
 * ### Pushing to a Self-Hosted Backend
 * **Example:** Pass the backend instead of a deployment
 * ```typescript
 * yield* Convex.Functions("Functions", {
 *   backend: { url: backend.url, adminKey: backend.adminKey },
 *   rootDir: ".",
 * });
 * ```
 *
 * ### Project Layout
 * `rootDir` holds the `convex/` folder and a `package.json` that lists `convex`.
 * In a monorepo, point it at the package.
 *
 * **Example:** A package in a monorepo
 * ```typescript
 * yield* Convex.Functions("Functions", {
 *   deployment,
 *   rootDir: "./packages/backend",
 * });
 * ```
 *
 * ### Deploying served functions
 * Export each function from its source file with `main: import.meta.url`.
 * The path on its declaration determines its Convex module. For example,
 * `messages:add` and `messages:list` both go into `messages.js`. Alchemy builds
 * these entries in memory. Omit `rootDir`. No functions are discovered on disk.
 * A push replaces the full function set, including when switching from a folder.
 *
 * **Example:** Serve a mutation and a query in `src/messages.live.ts`
 * ```typescript
 * const here = { main: import.meta.url };
 * export const add = Convex.serve(AddMessage, here, AddMessageLive);
 * export const list = Convex.serve(ListMessages, here, ListMessagesLive);
 * export const messageFunctions = [add, list] as const;
 * ```
 *
 * **Example:** Serve a Node.js action in its own file
 * ```typescript
 * export const digest = Convex.serve(Sha256, { main: import.meta.url, runtime: "node" }, DigestLive);
 * ```
 *
 * **Example:** Deploy the functions, schema and scheduled job
 * ```typescript
 * yield* Convex.Functions("Functions", {
 *   deployment,
 *   functions: [...messageFunctions, digest],
 *   schema: [Messages],
 *   crons: [
 *     Convex.cronJob("tick", Duration.hours(1), AddMessage, { channel: "general", body: "tick" }),
 *   ],
 * });
 * ```
 *
 * **Example:** HTTP routes and an auth provider
 * Export `const AppHttp = Convex.http({ main: import.meta.url }, routes)` from the routes file.
 * ```typescript
 * yield* Convex.Functions("Functions", {
 *   deployment,
 *   functions: [add, list],
 *   http: AppHttp,
 *   auth: {
 *     providers: [
 *       { domain: "https://accounts.example.com", applicationID: "my-app" },
 *     ],
 *   },
 * });
 * ```
 *
 * ### Components
 * Each component in `components` declares its mount name. A component
 * that the app defines has the props of the app:
 * `functions`, `schema` and `crons`. Its tables are its own, and the app calls
 * its functions with `run` and their declarations. A component from a
 * package has `from`, and the app calls its functions by reference.
 *
 * **Example:** Mount a local audit log and an npm counter
 * Use `@alchemy.run/convex/Server` in handler files and `@alchemy.run/convex` in the stack.
 * `Entries` and `logFunctions` define the local component.
 * ```typescript
 * import type { ComponentApi } from "@convex-dev/sharded-counter/_generated/component.js";
 *
 * const Audit = Convex.Component("audit", {
 *   schema: [Entries],
 *   functions: logFunctions,
 * });
 * const Counter = Convex.Component<ComponentApi>("shardedCounter", {
 *   main: import.meta.url,
 *   from: "@convex-dev/sharded-counter/convex.config",
 * });
 *
 * yield* Convex.Functions("Functions", {
 *   deployment,
 *   functions: [...messageFunctions, digest, ...auditFunctions, ...hitFunctions],
 *   schema: [Messages],
 *   crons: AppCrons,
 *   http: AppHttp,
 *   components: [Audit, Counter],
 * });
 * ```
 *
 * **Example:** Call both components inside a mutation handler
 * ```typescript
 * yield* Audit.run(Append, { action: "page.view", detail: "home" });
 * yield* Convex.callMutation(Counter.api.public.add, { name: "home", count: 1 });
 * ```
 *
 * esbuild accepts both existing Convex files and virtual entry points.
 *
 * @resource
 * @product Functions
 */
export const Functions = Object.assign(
  <R>(id: string, input: FunctionsDeclaration | Effect.Effect<FunctionsDeclaration, never, R>) =>
    FunctionsResource(
      id,
      Effect.gen(function* () {
        const props: FunctionsDeclaration = Effect.isEffect(input) ? yield* input : input;
        if ("app" in props || "boundEnv" in props)
          return yield* Effect.die(
            new InvalidConvexProject({
              path: "app" in props ? "app" : "boundEnv",
              message: "Pass a folder or served functions.",
            }),
          );
        const prepared = yield* props.rootDir === undefined
          ? fromFunctions(id, props)
          : fromFolder(id, props);
        // Resolve declaration Effects only after removing live handlers and Layers.
        return (yield* resolveDeclarations(prepared)) as InputProps<ProviderProps>;
      }),
    ),
  FunctionsResource,
) as FunctionsClass;

/** The Layer of declared functions whose constructors bind resources. See {@link FunctionsDeclaration}. */
export type FunctionsLayer = Layer.Layer<any, ConfigError, DeclarationServices>;

// Keep ordinary inputs (including Config) and allow declarations where we
// call resolveDeclarations. Mapping over T preserves the two exclusive targets.
type DeclarationInput<T> = Input<T> | Declared<Input<T>, Providers>;
type DeclarationProps<T> = { [K in keyof T]: DeclarationInput<T[K]> };

/** A Convex Cloud deployment or a self-hosted backend, as `Convex.Functions` takes it. */
export type FunctionsTargetInput = DeclarationProps<FunctionsTarget>;

/** A folder supplies the exports. A Layer here only captures config and bindings. */
type Folder = DeclarationProps<FunctionsProps> & {
  functions?: FunctionsLayer;
} & { [K in Exclude<keyof Direct<[]>, "rootDir" | "functions" | "memo">]?: never };

/** Deploy either a conventional project or an explicit list of served functions. */
export type FunctionsDeclaration<
  Fns extends ReadonlyArray<ServedFunction> = ReadonlyArray<ServedFunction>,
> =
  | Folder
  | (DeclarationProps<FunctionsTarget & PushOptions> &
      Direct<Fns> &
      (
        | { functions: Fns }
        | { http: ServedHttp }
        | { schema: NonNullable<Direct<Fns>["schema"]> }
        | { auth: DeclarationInput<AuthConfig> }
        | { components: ReadonlyArray<AnyComponent> }
      ));

type Direct<Fns extends ReadonlyArray<ServedFunction>> = {
  rootDir?: never;
  /**
   * Compare the deployed modules and config. Set to false to always push.
   * File patterns compare those files instead, taken from the folder Alchemy
   * runs from.
   */
  memo?: MemoOptions | boolean;
  /**
   * List what `Convex.serve` returned with `{ main: import.meta.url }`.
   * A push replaces all functions, so include every path you want to keep.
   * Multiple functions can share a Layer. Alchemy builds it once at deploy
   * to capture resource bindings and config, and only exposes the paths listed here.
   */
  functions?: Fns;
  /** The tables of the app, or a schema made with Convex's own `defineSchema`. */
  schema?: SchemaInput;
  /**
   * `crons.ts` of an app without a `convex/` folder: every scheduled job,
   * made with `Convex.cronJob`. Give each job a unique name. Its target must
   * be in `functions`. A job is data: its name, its schedule,
   * the path of its function and the encoded arguments are a part of this
   * resource's props, and so of the state.
   */
  crons?: ReadonlyArray<CronJob<DeclarationsOf<Fns>["path"]>>;
  /** `http.ts` of an app without a `convex/` folder: Effect routes or a Convex router, through `Convex.http`. */
  http?: ServedHttp;
  /**
   * `auth.config.ts` of an app without a `convex/` folder: the providers
   * whose tokens the deployment takes. Use public values or outputs from
   * other resources. These values are saved in state and bundled with the app.
   * For deployment-only environment lookups, use a conventional `auth.config.ts`.
   */
  auth?: DeclarationInput<AuthConfig>;
  /**
   * The `configure` object of `authKit` in `convex.json`, for an app without
   * a `convex/` folder. Before each push, Alchemy adds these addresses to the
   * WorkOS AuthKit environment of `WORKOS_CLIENT_ID` and `WORKOS_API_KEY`.
   * Set both in `env`.
   */
  authKit?: DeclarationInput<AuthKitSettings>;
  /**
   * `convex.config.ts` of an app without a `convex/` folder: each component
   * that the app mounts. Give each `Convex.Component` a unique name. A
   * component comes from a package, or the app defines it with `functions`,
   * `schema`, `crons`, `http` and `components` of its own.
   */
  components?: ReadonlyArray<AnyComponent>;
  /**
   * The `node` object of `convex.json`, for an app without a `convex/`
   * folder. Convex installs the external packages imported by Node actions.
   */
  node?: BuildOptions["node"];
  /** The `bundler` object of `convex.json`, for an app without a `convex/` folder. */
  bundler?: BuildOptions["bundler"];
};

/** The components that the app defines, at any depth, by mount path. */
const localParts = (
  components: ReadonlyArray<AnyComponent> = [],
  parent?: string,
): ReadonlyArray<{ readonly name: string; readonly functions: ReadonlyArray<ServedFunction> }> =>
  components.flatMap((component) => {
    if (!("functions" in component)) return [];
    const name = mountPath(parent, component.name);
    return [{ name, functions: component.functions }, ...localParts(component.components, name)];
  });

type Uses = Array<{ fn: FunctionEntry; owner: string | undefined }>;
type LayerUses = Map<FunctionsLayer, Uses>;
type DirectDeclaration = Exclude<FunctionsDeclaration, Folder>;

/** @internal Discover local components while capturing the bindings of each handler Layer. */
export const functionsFromServer = <R>(
  id: string,
  prepare: (
    build: (layer: FunctionsLayer, uses: Uses) => Effect.Effect<Context.Context<unknown>>,
  ) => Effect.Effect<DirectDeclaration, never, R>,
) =>
  FunctionsResource(
    id,
    Effect.gen(function* () {
      const builder = yield* makeLayerBuilder(id);
      const props = yield* prepare(builder.build);
      const prepared = yield* describeFunctions(props, builder);
      return (yield* resolveDeclarations(prepared)) as InputProps<ProviderProps>;
    }),
  );

/** Build shared Layers once. Only the explicit list determines what Convex exports. */
const fromFunctions = (id: string, props: DirectDeclaration) =>
  Effect.gen(function* () {
    const { functions = [], components } = props;
    const invalid = (path: string, message: string) => new InvalidConvexProject({ path, message });
    if (!isArray(functions)) {
      return yield* invalid(
        "functions",
        "A Layer in `functions` is for a hand-written `convex/` folder. For a direct push, pass a list of served functions.",
      );
    }
    const layers: LayerUses = new Map();
    const parts = [{ name: undefined, functions }, ...localParts(components)];
    for (const part of parts) {
      for (const served of part.functions) {
        if (!isServedFunction(served)) {
          return yield* invalid(
            "functions",
            "Each entry in `functions` must come from Convex.serve with { main: import.meta.url }. Pass HTTP routes as `http`.",
          );
        }
        const { fn, layer } = served[FunctionSource];
        if (!layer) continue;
        const uses = layers.get(layer) ?? [];
        uses.push({ fn, owner: part.name });
        layers.set(layer, uses);
      }
    }
    return yield* describeFunctions(props, yield* constructed(id, layers));
  }).pipe(Effect.orDie);

const describeFunctions = (
  {
    functions = [],
    schema,
    crons,
    http,
    auth,
    components,
    node,
    bundler,
    ...rest
  }: DirectDeclaration,
  { boundEnv, bindings }: Effect.Success<ReturnType<typeof makeLayerBuilder>>,
) =>
  Effect.gen(function* () {
    const app = yield* describeModules(
      { functions, schema, crons, http, auth, components, node, bundler },
      (served) => {
        const { layer } = served[FunctionSource];
        return layer ? (bindings.get(layer) ?? []) : [];
      },
    );
    return {
      ...rest,
      boundEnv,
      // The values of `auth` can be outputs: they are resolved with the props.
      app: auth === undefined ? app : { ...app, auth },
    };
  }).pipe(Effect.orDie);

// Keep bindings separate until Alchemy resolves the user's entire env input.
const constructed = (id: string, layers: LayerUses) =>
  Effect.gen(function* () {
    const builder = yield* makeLayerBuilder(id);
    for (const [layer, uses] of layers) yield* builder.build(layer, uses);
    return builder;
  });

const makeLayerBuilder = (id: string) =>
  Effect.gen(function* () {
    const env: Record<string, Output.Output<string | Redacted.Redacted<string>>> = {};
    // Names captured while building the current Layer.
    let bound: Array<string> = [];
    const runtime: BaseRuntimeContext = {
      Type: "Convex.Functions",
      id,
      env,
      get: () => Effect.succeed(undefined),
      set: (key, output) =>
        Effect.sync(() => {
          env[key] = Output.map(output, packEnvValueKeepRedacted);
          bound.push(key);
          return key;
        }),
    };
    const ambient = yield* ConfigProvider.ConfigProvider;
    // A constructor's `Config` reads the deploying machine's value, which
    // the deployment then gets as a variable of the same name.
    const capturing = ConfigProvider.make((path) =>
      ambient
        .load(path)
        .pipe(
          Effect.tap((node) =>
            node?._tag === "Value"
              ? runtime.set(sanitizeKey(path.join("_")), Output.literal(Redacted.make(node.value)))
              : Effect.void,
          ),
        ),
    );
    // Resources a constructor declares resolve against this stack at runtime.
    const stack = yield* Stack;
    yield* runtime.set("ALCHEMY_STACK_NAME", Output.literal(stack.name));
    yield* runtime.set("ALCHEMY_STAGE", Output.literal(stack.stage));
    // One Layer at a time, so that `bound` holds the names of that Layer.
    const bindings = new Map<FunctionsLayer, string[]>();
    const construct = (layer: FunctionsLayer, uses: Uses) =>
      Effect.gen(function* () {
        // oxlint-disable-next-line effecttsgo/unsafe-effect-type-assertion -- the stack in context provides the providers and Stack the constructors name
        const build = Layer.build(layer) as Effect.Effect<
          Context.Context<unknown>,
          ConfigError,
          Scope.Scope
        >;
        bound = [];
        const context = yield* build.pipe(
          Effect.scoped,
          Effect.provideService(RuntimeContext, runtime),
          Effect.provideService(ConfigProvider.ConfigProvider, capturing),
          Effect.catch((error) => {
            const paths = uses.map(({ fn }) => `"${fn.path}"`).join(", ");
            return Effect.die(
              new InvalidConvexProject({
                path: "functions",
                message: `The constructor of the Layer${paths && ` for ${paths}`} reads \`Config\` that the deploy cannot supply. ${error.message}. Alchemy runs the constructor at deploy and copies each value it reads to the deployment. Set the variable where the deploy runs, or give it a default. To use a value from \`env\`, read it in the handler.`,
              }),
            );
          }),
        );
        // A resource that the Layer binds resolves against the stack.
        if (bound.length) bindings.set(layer, ["ALCHEMY_STACK_NAME", "ALCHEMY_STAGE", ...bound]);
        return context;
      });
    // A component can be mounted under several parents. Capture its bindings once.
    const built = new Map<FunctionsLayer, Context.Context<unknown>>();
    const build = (layer: FunctionsLayer, uses: Uses) =>
      Effect.gen(function* () {
        const context = built.get(layer) ?? (yield* construct(layer, uses));
        built.set(layer, context);
        for (const { fn, owner } of uses) {
          if (!Context.isKey(fn) || Context.getOrUndefined(context, fn) === undefined) {
            const where = owner === undefined ? "" : ` of the component "${owner}"`;
            return yield* Effect.die(
              new InvalidConvexProject({
                path: "functions",
                message: `The Layer for "${fn.path}"${where} does not implement that function.`,
              }),
            );
          }
        }

        return context;
      });
    return { boundEnv: env, bindings, build };
  });

/** The props for an app with a hand-written `convex/` folder, which `rootDir` names. */
const fromFolder = (id: string, props: Folder) => {
  const { functions, ...folder } = props;
  const { schema, crons, http, auth, authKit, components, node, bundler } = folder;
  if (
    (functions !== undefined && !Layer.isLayer(functions)) ||
    [schema, crons, http, auth, authKit, components, node, bundler].some(
      (prop) => prop !== undefined,
    )
  ) {
    return Effect.die(
      new InvalidConvexProject({
        path: "rootDir",
        message:
          "Choose a project folder or explicit declarations. Remove `rootDir` to deploy only the declared functions.",
      }),
    );
  }
  return functions === undefined
    ? Effect.succeed(folder)
    : constructed(id, new Map([[functions, []]])).pipe(
        Effect.map(({ boundEnv }) => ({ ...folder, boundEnv })),
      );
};

const urlOf = (props: FunctionsTarget) => (props.deployment ?? props.backend).url;

/** What to add to WorkOS before a push. A folder says so in `convex.json`, per deployment type. */
const authKitOf = Effect.fn(function* (props: ProviderProps, json: ProjectJson) {
  if (props.app) return props.authKit;
  // Like the CLI, which reads the section only for a cloud deployment.
  if (!props.deployment) return undefined;
  const authKit = (yield* json)?.authKit;
  if (!authKit) return undefined;
  const { deploymentName } = props.deployment;
  const { deploymentType } = yield* management.getDeployment({ deploymentName });
  const section = new Map(Object.entries(authKit)).get(deploymentType);
  return section && (yield* fillBuildEnv(section.configure || {}));
});

/** Plan and apply compare the same inputs. */
const prepareDeployment = Effect.fn(function* (
  props: ProviderProps,
  desired: Record<string, string>,
  salt: Redacted.Redacted<string>,
  generated: ReturnType<typeof generatedFiles>,
) {
  const path = yield* Path.Path;
  const cwd = props.rootDir ?? initialCwd;
  const root = path.resolve(initialCwd, cwd);
  // Share one read between the build, file tracking and AuthKit.
  const json = props.app ? Effect.undefined : yield* Effect.cached(readConvexJson(root));
  const input = props.app ? { spec: props.app } : { appDir: props.rootDir };
  // esbuild names an importer by its real path.
  const fs = yield* FileSystem.FileSystem;
  const realRoot = yield* fs.realPath(root).pipe(Effect.orElseSucceed(() => root));
  const texts = new Map(generated.map((file) => [path.resolve(realRoot, file.path), file.text]));
  // A cyclic dependency can change an input during apply, such as the auth
  // issuer or a generated file.
  const build = buildPushRequest(input, json, texts).pipe(
    Artifacts.cached(
      "convex-request:" + (yield* hashInput(generated.length ? { input, generated } : input)),
    ),
  );
  // A resource that makes a file can make more during the deploy, such as a
  // build that the app imports. Then the plan cannot bundle: it tracks files.
  const watchFiles = generated.length > 0 || typeof props.memo === "object";
  const app = watchFiles ? undefined : yield* build;
  let files: string | undefined;
  if (watchFiles && props.memo !== false) {
    const memo = typeof props.memo === "object" ? props.memo : {};
    files = yield* hashDirectory({ cwd, memo });
    if (!props.app && !memo.include && !memo.exclude) {
      const { functions } = yield* readProjectConfig(root, json);
      if (!isPathWithin(root, functions, root)) {
        files += yield* hashDirectory({ cwd: path.resolve(root, functions), memo });
      }
    }
  }
  const authKit = yield* authKitOf(props, json);
  const { version } = yield* Effect.promise(() => import("esbuild"));
  const hash = yield* hashInput({
    files,
    generated: generated.length ? generated : undefined,
    // Without a bundle to compare, compare the declarations.
    declared: watchFiles ? props.app : undefined,
    authKit,
    url: urlOf(props),
    revision: props.backend?.dataRevision,
    env: envHash(desired, Redacted.value(salt)),
    app:
      app && !props.app
        ? { ...app, nodeDependencies: app.nodeDependencies.toSorted(byPackageName) }
        : app,
    esbuild: version,
  });
  return { hash, authKit, build: app ? Effect.succeed(app) : build };
});

// A reverse proxy can serve independent backends under different path prefixes.
const deploymentUrl = (url: string) => {
  const target = URL.parse(url);
  return target ? target.origin + target.pathname.replace(/\/+$/, "") : url;
};

// Older state only stored the origin. Recover the path and revision from its props.
const previousState = (saved: FunctionsState, olds: ProviderProps | undefined) => {
  if (saved.dataRevision !== undefined || !olds?.backend) return saved;
  const { url, dataRevision } = olds.backend;
  if (URL.parse(url)?.origin !== saved.url) return saved;
  return { ...saved, url: deploymentUrl(url), dataRevision: dataRevision ?? null };
};

const sameTarget = (saved: FunctionsState, props: FunctionsTarget) =>
  deploymentUrl(urlOf(props)) === saved.url &&
  (props.backend?.dataRevision ?? null) === (saved.dataRevision ?? null);

// Replacement cleanup runs after the new Functions are live. Like Route 53,
// check who owns the target before deleting anything from the old generation.
const namesToDelete = Effect.fn(function* (fqn: string, instanceId: string, saved: FunctionsState) {
  const stack = yield* Stack;
  const state = yield* yield* State;
  const current = yield* state.get({ stack: stack.name, stage: stack.stage, fqn });
  if (current?.status === "replacing") {
    // An interrupted switch has no output. The address may already serve a new database.
    const next = current.props.backend ?? current.props.deployment;
    if (typeof next?.url !== "string" || deploymentUrl(next.url) === saved.url) return [];
  }
  if (
    current?.status !== "replaced" ||
    current.instanceId === instanceId ||
    current.attr.url !== saved.url
  )
    return saved.envNames;
  if ((current.attr.dataRevision ?? null) !== (saved.dataRevision ?? null)) return [];
  // A refused A → B switch can return to A. Keep even unchanged values that A still needs.
  const active = new Set<string>(current.attr.envNames);
  return saved.envNames.filter((name) => !active.has(name));
});

/** The mount path of every component in the app's declarations, such as `shop/audit`. */
const componentNames = (
  components: ReadonlyArray<ComponentSpec> = [],
  parent?: string,
): Array<string> =>
  components.flatMap((component) => {
    const name = mountPath(parent, component.name);
    return [name, ...("modules" in component ? componentNames(component.components, name) : [])];
  });

/** The project's default variables for this deployment's type, which it took on creation. */
const inheritedOf = Effect.fn(function* (deploymentName: string) {
  const { projectId, deploymentType } = yield* management.getDeployment({ deploymentName });
  const { items } = yield* management.listDefaultEnvironmentVariables({
    projectId,
    deploymentType,
  });
  return Object.fromEntries(items.map((item) => [item.name, item.value]));
});

// After an interrupted update, destroy can receive the attempted props.
// Keep the hashes with the last successful output. Only older state needs olds.
const managedHashes = (output: FunctionsState, olds: ProviderProps | undefined) =>
  output.envHashes ??
  hashEnvValues(unwrapRedacted({ ...olds?.env, ...olds?.boundEnv }), output.salt);

export const FunctionsProvider = () =>
  Provider.effect(
    FunctionsResource,
    Effect.gen(function* () {
      const services = yield* Effect.context<FileSystem.FileSystem | Path.Path>();

      /** A key for one push, deleted afterwards whatever happens. */
      const withTarget = <A, E, R>(
        { deployment: target, backend }: FunctionsTarget,
        use: (target: PushTarget) => Effect.Effect<A, E, R>,
      ) => {
        if (!target) return use({ url: backend.url, token: backend.adminKey });
        return Effect.acquireUseRelease(
          Effect.gen(function* () {
            const name = `alchemy-push-${yield* Effect.sync(() => randomBytes(4).toString("hex"))}`;
            const now = yield* Clock.currentTimeMillis;
            const { deployKey } = yield* createOnce(
              management.createDeployKey({
                deploymentName: target.deploymentName,
                name,
                allowedActions: PUSH_ACTIONS as management.CreateDeployKeyRequest["allowedActions"],
                expiresAt: now + PUSH_KEY_LIFETIME_MS,
              }),
            );
            return { name, deployKey };
          }),
          ({ deployKey }) => use({ url: target.url, token: deployKey }),
          ({ name }) =>
            management.deleteDeployKey({ deploymentName: target.deploymentName, id: name }).pipe(
              Effect.catchTag(["DeployKeyNotFound", "DeploymentNotFound"], () => Effect.void),
              Effect.catch((error) =>
                Effect.logWarning(
                  `Could not delete push key ${name} on ${target.deploymentName} (${error.message}). It stops working within ${PUSH_KEY_LIFETIME_MS / 60_000} minutes.`,
                ),
              ),
            ),
        );
      };

      const reconcile = Effect.fn(function* ({
        fqn,
        news,
        olds,
        output,
        session,
        bindings,
      }: {
        fqn: string;
        news: ProviderProps;
        olds: ProviderProps | undefined;
        output: FunctionsAttributes | undefined;
        session: { note: (note: string) => Effect.Effect<void> };
        bindings: ReadonlyArray<{ data: Functions["Binding"] }>;
      }) {
        // The file of an earlier deploy: push when this deploy's file is made.
        if (output && waitsForFile(bindings)) {
          yield* session.note("Waiting for a generated file...");
          return output;
        }
        const generated = generatedFiles(bindings);
        const saved = output && previousState(output, olds);
        const salt =
          output?.salt ?? Redacted.make(yield* Effect.sync(() => randomBytes(32).toString("hex")));
        const desired = yield* resolveEnv(news.env, news.boundEnv);
        // Hashed before the push: a file that changes while the push runs
        // makes the next plan push again.
        const { hash, authKit, build } = yield* prepareDeployment(
          news,
          desired,
          salt,
          generated,
        ).pipe(Effect.provide(services));

        const url = deploymentUrl(urlOf(news));
        const dataRevision = news.backend?.dataRevision ?? null;
        const previous = saved && sameTarget(saved, news) ? saved : undefined;
        const managed = previous?.envNames ?? [];
        let after: ReadonlyArray<EnvChange> = [];
        const expected = previous ? managedHashes(previous, olds) : {};
        const envHashes = hashEnvValues(desired, salt);
        const remove = Effect.fn(function* (target: PushTarget) {
          const on = Effect.provide(fromDeployment(target));
          const current = yield* on(readEnv());
          after = yield* checkedRemovals(after, current, expected, salt, Effect.logWarning);
          if (!after.length) return;
          yield* session.note(`Removing ${after.length} environment variables...`);
          yield* on(writeEnv(after));
        });
        // Once the code is live, record both new names and outstanding
        // removals. Their presence in envNames makes diff retry cleanup.
        const cleanup = <R>(effect: Effect.Effect<void, Provider.ProviderError, R>) =>
          effect.pipe(
            Effect.catch((error) => {
              for (const { name } of after) envHashes[name] = expected[name]!;
              return Effect.logWarning(
                `Convex accepted the push. Cleanup of ${after.map(({ name }) => name).join(", ")} is pending (${error._tag}). Alchemy will retry removal on the next deploy.`,
              );
            }),
          );
        const request = yield* build.pipe(Effect.provide(services));
        yield* withTarget(news, (target) =>
          Effect.gen(function* () {
            const on = Effect.provide(fromDeployment(target));

            // Observe the deployment, never `output`: someone may have changed a value.
            const observed = yield* on(readEnv());
            let plan = planEnvSync(observed, desired, managed);
            // Prior edits hand a dropped name back to its owner.
            after = yield* checkedRemovals(plan.after, observed, expected, salt, Effect.logWarning);
            if (plan.foreign.length > 0 && news.deployment !== undefined) {
              plan = planEnvSync(
                observed,
                desired,
                managed,
                yield* inheritedOf(news.deployment.deploymentName),
              );
            }
            if (plan.foreign.length > 0 && !(yield* adoptionAllowed(fqn))) {
              return yield* new VariablesOwnedBySomeoneElse({
                url: target.url,
                names: plan.foreign,
                message: `Environment variables ${plan.foreign.join(", ")} already hold other values on ${target.url}. Re-run with --adopt to overwrite them, or remove them from env.`,
              });
            }

            if (authKit) {
              yield* session.note("Setting up WorkOS AuthKit...");
              const dropped = plan.after.map(({ name }) => [name, undefined] as const);
              yield* setUpAuthKit(authKit, {
                ...observed,
                ...desired,
                ...Object.fromEntries(dropped),
              });
            }

            if (plan.before.length > 0) {
              yield* session.note(`Setting ${plan.before.length} environment variables...`);
            }
            yield* session.note("Pushing functions...");
            yield* pushCode({
              request,
              target,
              observed,
              desired,
              plan,
              skipLargeIndexesCheck: news.skipLargeIndexesCheck === true,
              allowUnstagingSchema: news.allowUnstagingSchema === true,
            });
            if (after.length) yield* cleanup(remove(target));
          }),
        );

        return {
          dataRevision,
          url,
          envNames: Object.keys(envHashes).toSorted(),
          envHashes,
          componentNames: news.app ? componentNames(news.app.components) : null,
          hash,
          salt,
        } satisfies FunctionsState;
      });

      return {
        diff: Effect.fn(function* ({ news, olds, output, newBindings }) {
          if (!output || !("rootDir" in news || "app" in news)) return;
          const target = news.deployment ?? news.backend;
          const url = target && "url" in target ? target.url : undefined;
          const savedState = previousState(output, olds);
          if (typeof url !== "string" || deploymentUrl(url) !== savedState.url)
            return { action: "replace" } as const;

          // A reset at the same URL leaves no old database to clean up. Older
          // records only identify it through their props. Retire that record
          // before the push so a retry cannot delete from the new database.
          const revision =
            news.backend && "dataRevision" in news.backend ? news.backend.dataRevision : undefined;
          if (!isResolved(revision) || revision !== (savedState.dataRevision ?? undefined)) {
            if (!("dataRevision" in output) && olds?.backend)
              return { action: "replace", deleteFirst: true } as const;
            return { action: "update" } as const;
          }

          // Only the names matter here. Values and auth can still be Outputs.
          const { env, boundEnv, app } = news;
          const removed =
            Output.isOutput(env) ||
            Effect.isEffect(env) ||
            Output.isOutput(boundEnv) ||
            Effect.isEffect(boundEnv)
              ? []
              : removedEnvNames(output.envNames, { ...env, ...boundEnv });
          const deletes = removed.map((name) => ({
            name: "environment variable " + name,
            type: "Convex.EnvironmentVariable",
          }));
          const previous = savedState.componentNames;
          if (Boolean(previous) !== Boolean(app)) {
            deletes.push({
              name: "previous function set (switching between folder and declarations)",
              type: "Convex.Functions",
            });
          }
          if (previous && app && "modules" in app && isResolved(app.components)) {
            const names = new Set(componentNames(app.components));
            for (const name of previous) {
              if (!names.has(name))
                deletes.push({ name: "component " + name, type: "Convex.Component" });
            }
          }
          const update = { action: "update" as const, ...(deletes.length ? { deletes } : {}) };
          if (!isResolved<ProviderProps>(news) || !isResolved(newBindings))
            return deletes.length ? update : undefined;
          if (
            news.backend &&
            olds?.backend &&
            Redacted.value(news.backend.adminKey) !== Redacted.value(olds.backend.adminKey)
          )
            return update;
          const desired = yield* resolveEnv(news.env, news.boundEnv);
          if (!savedState.envHashes || news.memo === false || deletes.length) return update;
          if (waitsForFile(newBindings)) return update;
          const { hash } = yield* prepareDeployment(
            news,
            desired,
            output.salt,
            generatedFiles(newBindings),
          ).pipe(Effect.provide(services));
          return { action: hash === output.hash ? "noop" : "update" } as const;
        }),
        read: Effect.fn(function* ({ output, previous, olds }) {
          // Replacement admission passes the new target and the last successful
          // output. A return to the original backend keeps its ownership.
          const prior: FunctionsState | undefined = previous;
          if (prior?.envHashes && sameTarget(prior, olds)) return prior;
          return output;
        }),
        reconcile,
        // In a cycle, peers get the address and `reconcile` makes the first
        // push. Nothing is written here: the deployment may already serve an app.
        precreate: Effect.fn(function* ({ fqn, news }) {
          const url = urlOf(news);
          if (typeof url !== "string")
            return yield* new InvalidConvexProject({
              path: fqn,
              message:
                "The target of these functions comes from a resource that needs them first. Take `deployment` or `backend` from a resource that does not depend on Convex.Functions.",
            });
          return {
            url: deploymentUrl(url),
            envNames: [],
            hash: "",
            salt: Redacted.make(randomBytes(32).toString("hex")),
          };
        }),
        // Variables live on their deployment and go with it.
        list: () => Effect.succeed([]),
        delete: Effect.fn(function* ({ fqn, instanceId, olds, output, session }) {
          if (!output.envNames.length) return;
          // After an interrupted update, olds can be the attempted inputs.
          const saved: FunctionsState = output;
          const { envHashes } = saved;
          if (!envHashes)
            return yield* session.note(
              "Left environment variables in place because older state cannot verify their values: " +
                saved.envNames.join(", "),
            );
          if (!sameTarget(saved, olds)) return;

          const names = yield* namesToDelete(fqn, instanceId, saved);
          if (!names.length) return;
          const changes = names.map((name) => ({ name, value: null }));
          const update = Effect.gen(function* () {
            const safe = yield* checkedRemovals(
              changes,
              yield* readEnv(),
              envHashes,
              output.salt,
              (message) => session.note(message),
            );
            if (safe.length) yield* writeEnv(safe);
          });
          yield* (
            olds.backend !== undefined
              ? update.pipe(
                  Effect.provide(
                    fromDeployment({ url: olds.backend.url, token: olds.backend.adminKey }),
                  ),
                )
              : onDeployment(olds.deployment.url, update)
          ).pipe(
            // A deployment that has gone took its variables with it.
            Effect.catchTag(GONE, () => Effect.void),
            // Convex won't remove a variable that the pushed auth config reads or
            // `convex.config` requires. That can't block a destroy, and the
            // deployment usually goes next.
            Effect.catchTag(
              ["AuthConfigMissingEnvironmentVariable", "RequiredEnvironmentVariable"],
              () => session.note("Left variables in place: the pushed code needs them."),
            ),
          );
        }),
      };
    }),
  );

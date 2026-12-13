import { createHash, randomBytes } from "node:crypto";
import * as deployment from "@distilled.cloud/convex/deployment";
import * as management from "@distilled.cloud/convex/management";
import { hashDirectory, type MemoOptions } from "alchemy/Command/Memo";
import { isResolved } from "alchemy/Diff";
import type { Input, InputProps } from "alchemy/Input";
import * as Output from "alchemy/Output";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import {
  type BaseRuntimeContext,
  packEnvValueKeepRedacted,
  RuntimeContext,
  sanitizeKey,
} from "alchemy/RuntimeContext";
import { Stack } from "alchemy/Stack";
import { collectRedactedSecrets } from "alchemy/Util/Redaction";
import * as Clock from "effect/Clock";
import type { ConfigError } from "effect/Config";
import * as ConfigProvider from "effect/ConfigProvider";
import type * as Context from "effect/Context";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import type * as FileSystem from "effect/FileSystem";
import type * as HttpClient from "effect/http/HttpClient";
import * as Layer from "effect/Layer";
import type * as Path from "effect/Path";
import * as Redacted from "effect/Redacted";
import type * as Scope from "effect/Scope";
import type { AuthConfig } from "./AuthConfig.ts";
import { type AnyComponent, isLocalComponent } from "./Component.ts";
import { type Credentials, fromDeployment } from "./Credentials.ts";
import type { CronJob } from "./CronJob.ts";
import type { AnyHttpModule } from "./HttpModule.ts";
import { adoptionAllowed } from "./internal/adopt.ts";
import { InvalidConvexProject } from "./internal/bundle/errors.ts";
import { buildPushRequest } from "./internal/bundle/pushRequest.ts";
import { GONE, onDeployment } from "./internal/deployment.ts";
import { type EnvChange, envHash, planEnvSync, removedEnvNames } from "./internal/env.ts";
import { moduleInputs } from "./internal/layers/memo.ts";
import {
  type AppSpec,
  type BundlerOptions,
  type ComponentInput,
  describeModules,
  implementedPaths,
  packageDirOf,
  type NodeOptions,
} from "./internal/layers/modules.ts";
import { pushCode, type PushTarget } from "./internal/push.ts";
import { createOnce } from "./internal/retry.ts";
import type { Providers } from "./Providers.ts";
import {
  type DeclarationServices,
  type DeclarationsOf,
  FunctionSource,
  isServedFunction,
  type ServedFunction,
} from "./Serve.ts";
import type { Table } from "./Table.ts";

export {
  BundleFailed,
  ConvexPackageNotFound,
  GeneratedCodeMissing,
  InvalidConvexProject,
  UnsupportedConvexVersion,
} from "./internal/bundle/errors.ts";
export {
  CodePushFailed,
  ConcurrentPush,
  PushOutcomeUnknown,
  SchemaValidationFailed,
} from "./internal/push.ts";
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
        /** Changes when the backend's data starts over; the push runs again then. */
        dataRevision?: string;
      };
      deployment?: never;
    };

export type FunctionsProps = FunctionsTarget & {
  /** Folder holding the app's `convex/` directory and a `package.json` listing `convex`. */
  rootDir: string;
  /**
   * Environment variables for the deployment. New and changed values are set
   * before the push, because `auth.config.ts` may read them. A name removed
   * here is deleted after the push succeeds. A variable set by hand and never
   * listed is left alone.
   */
  env?: Record<string, string | Redacted.Redacted<string>>;
  /**
   * Which files decide whether to push again. By default every file not
   * ignored by git in `rootDir`, plus the nearest lockfile. Function source files outside
   * that folder are tracked too. Include their other dependencies in `memo.include`.
   * @default true
   */
  memo?: MemoOptions | boolean;
  /**
   * Push when it drops an index of a table with 100,000 documents or more,
   * or adds one that is not staged to such a table. Without it the deploy
   * fails before the push, as `convex deploy` does without
   * `--skip-large-indexes-check`. When the deployment gives no table sizes,
   * it also fails for a push that drops any index.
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
  /**
   * An app without a `convex/` folder, as plain data: what `functions`,
   * `schema`, `crons`, `http`, `auth`, `components`, `node` and `bundler` of
   * {@link FunctionsDeclaration} hold. Alchemy writes the modules of the
   * push from it.
   * @internal
   */
  app?: AppSpec;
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

export type Functions = Resource<
  "Convex.Functions",
  FunctionsProps,
  FunctionsAttributes,
  { kind: "assets" | "initialEnv" },
  Providers
>;

/** An asset publisher prepares files imported by the app before Alchemy bundles it. */
export interface FunctionAssets {
  /** Include every build input outside the app's watched files. This runs during planning. */
  fingerprint: (
    target: FunctionsTarget & { rootDir: string },
  ) => Effect.Effect<string, Provider.ProviderError, FileSystem.FileSystem | Path.Path>;
  /** Acquire temporary access in this scope. It closes after the final push or any failure. */
  prepare: (target: FunctionsTarget & { rootDir: string }) => Effect.Effect<
    {
      /** Only when the component is missing. Install it, then prepare its files once more. */
      afterInstall?: Effect.Effect<void, Provider.ProviderError>;
      /** Runs only after the code serving the prepared files has committed. */
      afterPush: Effect.Effect<void, Provider.ProviderError>;
    },
    Provider.ProviderError,
    Credentials | HttpClient.HttpClient | Scope.Scope
  >;
}

/** Generate variables once, given only the names already on this deployment. */
export type InitialEnv = (existing: ReadonlySet<string>) => Record<string, string>;

// The stack owns each resource for one evaluation. Keep executable code out of
// props and state. A persisted binding without its implementation must fail closed.
const publishers = new WeakMap<object, FunctionAssets>();
const initializers = new WeakMap<object, InitialEnv>();

const attach =
  <A>(kind: "assets" | "initialEnv", implementations: WeakMap<object, A>, value: A) =>
  <E, R>(resource: Effect.Effect<Functions, E, R>) =>
    Effect.tap(resource, (fn) =>
      Effect.gen(function* () {
        if (implementations.get(fn) === value) return;
        if (implementations.has(fn))
          return yield* Effect.die(
            new InvalidConvexProject({
              path: fn.FQN,
              message: "Only one " + kind + " binding is allowed per Convex.Functions.",
            }),
          );
        implementations.set(fn, value);
        yield* fn.bind(kind, { kind });
      }),
    );

/** Attach one asset publisher to the functions that serve its files. */
export const withFunctionAssets = (publisher: FunctionAssets) =>
  attach("assets", publishers, publisher);

/** Initialize missing variables before a push. Existing and managed names cannot be replaced.
 * These values stay with the deployment when the resource is removed. */
export const withInitialEnv = (initialize: InitialEnv) =>
  attach("initialEnv", initializers, initialize);

const extensions = Effect.fn(function* (
  fqn: string,
  bindings: ReadonlyArray<{ data: Functions["Binding"] }>,
) {
  const resource = (yield* Stack).resources[fqn];
  const assets = resource && publishers.get(resource);
  const initialize = resource && initializers.get(resource);
  for (const { data } of bindings) {
    if (!(data.kind === "assets" ? assets : initialize))
      return yield* new InvalidConvexProject({
        path: fqn,
        message: "Missing Convex.Functions binding: " + data.kind,
      });
  }
  return { assets, initialize };
});

const FunctionsResource = Resource<Functions>("Convex.Functions");

/**
 * Sets a deployment's environment variables, then bundles and pushes its
 * Convex functions. Skips the push when nothing changed.
 *
 * Alchemy bundles the installed `convex` runtime and the app with Rolldown.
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
 * - It does not set up WorkOS AuthKit: `authKit` in `convex.json` gets a
 *   warning, and the variables of AuthKit must be set by other means.
 * - It stops with `InvalidConvexProject` for a key of `convex.json` that it
 *   does not know, where `convex deploy` warns and goes on.
 * - It sends all modules in one plain JSON request.
 *
 * It needs `convex` 1.48.0 or a later 1.x version, or it fails with
 * `UnsupportedConvexVersion`. The app supplies the Convex runtime. The CLI
 * uses esbuild, so chunk names, source maps and code bytes can differ.
 *
 * ### Environment Variables
 * New and changed values are set before the push, because `auth.config.ts`
 * may read them. A name you remove is deleted after the push succeeds, so one
 * deploy can stop reading a variable and drop it. If Convex refuses the push, Alchemy restores the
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
 * To generate a value only when missing, pipe the declaration through
 * `withInitialEnv`. The callback runs at push time and sees names only.
 * Serialize deployments to this target. Convex has no conditional write.
 *
 * **Example:** Initialize a secret once
 * ```typescript
 * yield* Convex.Functions("Functions", { deployment, rootDir: "." }).pipe(
 *   Convex.withInitialEnv((names): Record<string, string> =>
 *     names.has("APP_KEY") ? {} : { APP_KEY: crypto.randomUUID() },
 *   ),
 * );
 * ```
 *
 * Asset publishers can attach with `withFunctionAssets`. Alchemy bundles the
 * prepared files and pushes once. If a component needs installing, the
 * first push installs it. Alchemy then runs the publisher's `afterInstall`
 * step and bundles again. Failure after that first commit leaves the
 * installed code and its variables in place. No failed or uncertain push
 * invokes the next publishing step.
 *
 * ### Failed Pushes
 * Convex makes the new code live in one last request. A failure before it,
 * such as `CodePushFailed`, `SchemaValidationFailed` when documents do not
 * match the new schema, leaves the earlier code running and puts the variables back.
 * On `ConcurrentPush`, another writer may have changed the variables.
 * Alchemy leaves them in place. Check them before deploying again.
 * If that last request gets no clear answer, the deploy fails with
 * `PushOutcomeUnknown`: the new code may be live, so the variables stay as
 * they are. Deploy again.
 *
 * ### Checks Before the Push
 * As `convex deploy` without a terminal, the deploy stops before the push
 * when the push drops an index of a table with 100,000 documents or more
 * (`LargeIndexDeletion`), adds an index that is not staged to such a table
 * and would wait for its backfill (`LargeIndexBackfill`), or discards the
 * validation of a staged validator (`StagedValidatorDeletion`).
 *
 * A deployment that cannot evaluate the schema gives no table sizes. The
 * deploy then stops with `LargeIndexDeletion` when the push drops any index,
 * and the other two checks do not run.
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
 * ### Credentials
 * On Convex Cloud each push makes a deploy key that can only push and manage
 * variables, expires after two hours, and is deleted once the push ends. No
 * key is kept in state. A self-hosted backend uses its admin key.
 *
 * ### Deciding When to Push
 * A push runs when a file not ignored by git changes, or when a variable does.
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
 * these entries in memory. Keep `convex/` and `convex.json` out of this package.
 *
 * **Example:** Serve a mutation and a query in `src/messages.live.ts`
 * ```typescript
 * const here = { main: import.meta.url };
 * export const add = Convex.serve(AddMessage, AddMessageLive, here);
 * export const list = Convex.serve(ListMessages, ListMessagesLive, here);
 * export const messageFunctions = [add, list] as const;
 * ```
 *
 * **Example:** Serve a Node.js action in its own file
 * ```typescript
 * export const digest = Convex.serve(Sha256, DigestLive, { main: import.meta.url, runtime: "node" });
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
 * ```typescript
 * yield* Convex.Functions("Functions", {
 *   deployment,
 *   functions: [add, list],
 *   http: Http,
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
 * The same Rolldown build accepts existing Convex files or virtual entry points.
 *
 * @resource
 * @product Functions
 */
export const Functions = Object.assign((id: string, props: FunctionsDeclaration) => {
  const { functions, schema, crons, http, auth, components, node, bundler } = props;
  const direct =
    "modules" in props ||
    Array.isArray(functions) ||
    [schema, crons, http, auth, components, node, bundler].some((prop) => prop !== undefined);
  return FunctionsResource(
    id,
    // A declaration's Layer never reaches state: only its bound variables do.
    (direct ? fromFunctions(id, props) : fromFolder(id, props)) as InputProps<FunctionsProps>,
  );
}, FunctionsResource) as typeof FunctionsResource &
  (<const Id extends string, const Fns extends ReadonlyArray<ServedFunction> = readonly []>(
    id: Id,
    props: FunctionsDeclaration<Fns>,
  ) => Effect.Effect<Functions, never, Providers>);

/** The Layer of declared functions whose constructors bind resources. See {@link FunctionsDeclaration}. */
export type FunctionsLayer = Layer.Layer<any, ConfigError, DeclarationServices>;

/** Deploy either a conventional project or an explicit list of served functions. */
export type FunctionsDeclaration<
  Fns extends ReadonlyArray<ServedFunction> = ReadonlyArray<ServedFunction>,
> = Omit<InputProps<FunctionsProps>, "rootDir" | "app"> & {
  /**
   * Package holding the app and its `convex` dependency. For a list of functions
   * this defaults to the package of the first function by path, or of the HTTP routes.
   */
  rootDir?: InputProps<FunctionsProps>["rootDir"];
  /**
   * List the exports made with `Convex.serve(fn, layer, { main: import.meta.url })`.
   * A push replaces all functions, so include every path you want to keep.
   * Multiple functions can share a Layer. Alchemy builds it once at deploy
   * to capture resource bindings and config, and only exposes the paths listed here.
   *
   * With a hand-written `convex/` folder, pass the Layer itself when its
   * constructors bind resources or read config. The folder supplies the exports.
   */
  functions?: Fns | FunctionsLayer;
  /**
   * `schema.ts` of an app without a `convex/` folder: every table of the
   * app. Alchemy writes the schema module from the tables at deploy. No file
   * of the app is bundled for it.
   */
  schema?: ReadonlyArray<Table<any, any, any>>;
  /**
   * `crons.ts` of an app without a `convex/` folder: every scheduled job,
   * made with `Convex.cronJob`. Give each job a unique name. Its target must
   * be in `functions`. A job is data: its name, its schedule,
   * the path of its function and the encoded arguments are a part of this
   * resource's props, and so of the state.
   */
  crons?: ReadonlyArray<CronJob<DeclarationsOf<Fns>["path"]>>;
  /** `http.ts` of an app without a `convex/` folder: the class made with `Convex.HttpModule`. */
  http?: AnyHttpModule;
  /**
   * `auth.config.ts` of an app without a `convex/` folder: the providers
   * whose tokens the deployment takes. A value is a text, which can be the
   * output of another resource, or `Convex.environmentVariable("NAME")` for a
   * value that the backend reads from a variable of the deployment. A text
   * is a part of the state.
   */
  auth?: Input<AuthConfig>;
  /**
   * `convex.config.ts` of an app without a `convex/` folder: each component
   * that the app mounts. Give each `Convex.Component` a unique name. A
   * component comes from a package, or the app defines it with `functions`,
   * `schema` and `crons` of its own.
   */
  components?: ReadonlyArray<AnyComponent>;
  /**
   * The `node` object of `convex.json`, for an app without a `convex/`
   * folder. Convex installs the external packages imported by Node actions.
   */
  node?: NodeOptions;
  /** The `bundler` object of `convex.json`, for an app without a `convex/` folder. */
  bundler?: BundlerOptions;
};

const isList = (value: FunctionsDeclaration["functions"]): value is ReadonlyArray<ServedFunction> =>
  Array.isArray(value);

/** Build shared Layers once. Only the explicit list determines what Convex exports. */
const fromFunctions = (id: string, props: FunctionsDeclaration) =>
  Effect.gen(function* () {
    const { functions = [], schema, crons, http, auth, components, node, bundler, ...rest } = props;
    const invalid = (path: string, message: string) => new InvalidConvexProject({ path, message });
    if ("modules" in props) {
      return yield* invalid("modules", "Pass a list of served functions in `functions`.");
    }
    if (!isList(functions)) {
      return yield* invalid(
        "functions",
        "A Layer in `functions` is for a hand-written `convex/` folder. For a direct push, pass a list of served functions.",
      );
    }
    if (
      [props.functions, schema, crons, http, auth, components].every((prop) => prop === undefined)
    ) {
      return yield* invalid(
        node === undefined ? "bundler" : "node",
        "A hand-written `convex/` folder has its Node.js and bundler settings in `convex.json`.",
      );
    }
    const layers = new Map<FunctionsLayer, number>();
    const parts = [
      functions,
      ...(components ?? []).filter(isLocalComponent).map((part) => part.functions),
    ];
    for (const part of parts) {
      for (const served of part) {
        if (!isServedFunction(served)) {
          return yield* invalid(
            "functions",
            "Each entry in `functions` must be an export of Convex.serve(fn, layer, { main: import.meta.url }). Pass HTTP routes as `http`.",
          );
        }
        const { layer } = served[FunctionSource];
        if (!layers.has(layer)) layers.set(layer, layers.size);
      }
    }
    const built = yield* constructed(id, rest, [...layers.keys()]);
    const inputs = (served: ServedFunction) => {
      const index = layers.get(served[FunctionSource].layer)!;
      return {
        served,
        implemented: implementedPaths(built.keys[index] ?? []),
        bound: built.bound[index] ?? [],
      };
    };
    const componentInputs: Array<ComponentInput> = [];
    for (const component of components ?? []) {
      if (!isLocalComponent(component)) {
        componentInputs.push({ component });
        continue;
      }
      const entries = component.functions.map(inputs);
      const binding = entries.find((entry) => entry.bound.length > 0);
      if (binding !== undefined) {
        const { path } = binding.served[FunctionSource].fn;
        return yield* invalid(
          `components.${component.name}.functions`,
          `The Layer for "${path}" of the component "${component.name}" reads \`Config\` or binds a resource at deploy (${binding.bound.join(", ")}). Read it in a function of the app and pass it to the component as an argument.`,
        );
      }
      componentInputs.push({
        component,
        part: { functions: entries, schema: component.schema, crons: component.crons },
      });
    }
    const app = yield* describeModules({
      functions: functions.map(inputs),
      schema,
      crons,
      http,
      auth,
      components: components === undefined ? undefined : componentInputs,
      node,
      bundler,
    });
    const anchor = app.modules[0]?.functions[0] ?? app.http;
    const rootDir =
      rest.rootDir ?? (anchor === undefined ? undefined : yield* packageDirOf(anchor.main));
    if (rootDir === undefined) {
      return yield* new InvalidConvexProject({
        path: "rootDir",
        message:
          "There is no served function and no `http`, so no file says where the app is. Pass `rootDir`: the folder with the `package.json` that lists `convex`.",
      });
    }
    return {
      ...built.props,
      rootDir,
      // The values of `auth` can be outputs: they are resolved with the props.
      app: auth === undefined ? app : { ...app, auth },
    };
  }).pipe(Effect.orDie);

/**
 * Run the constructors of each Layer in `functions` with this resource as
 * their host, and return the props with every variable they bound added to
 * `env`, and for each Layer the keys of the services that it provides.
 */
const constructed = (
  id: string,
  rest: Omit<FunctionsDeclaration, "functions">,
  functions: ReadonlyArray<FunctionsLayer>,
) =>
  Effect.gen(function* () {
    const env: Record<string, unknown> = {};
    // The names that the constructors of the Layer in work have set.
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
    const layers = yield* Effect.forEach(functions, (layer) => {
      // oxlint-disable-next-line effecttsgo/unsafe-effect-type-assertion -- the stack in context provides the providers and Stack the constructors name
      const build = Layer.build(layer) as Effect.Effect<
        Context.Context<unknown>,
        ConfigError,
        Scope.Scope
      >;
      return Effect.suspend(() => {
        bound = [];
        return build;
      }).pipe(
        Effect.map((context) => ({ keys: [...context.mapUnsafe.keys()], bound })),
        Effect.scoped,
        Effect.provideService(RuntimeContext, runtime),
        Effect.provideService(ConfigProvider.ConfigProvider, capturing),
        Effect.orDie,
      );
    });
    return {
      keys: layers.map((layer) => layer.keys),
      /** For each Layer, the names of the variables that its constructors set. */
      bound: layers.map((layer) => layer.bound),
      props: {
        ...rest,
        env: Object.assign({}, rest.env as Record<string, unknown> | undefined, env),
      } as InputProps<FunctionsProps>,
    };
  });

/** The props for an app with a hand-written `convex/` folder, which `rootDir` names. */
const fromFolder = (id: string, props: FunctionsDeclaration) => {
  const { functions, ...rest } = props;
  if (rest.rootDir === undefined) {
    return Effect.die(
      new InvalidConvexProject({
        path: "rootDir",
        message:
          "Pass `rootDir`: the folder with the app's `convex/` folder and the `package.json` that lists `convex`. Only an app defined by served functions or HTTP routes can omit it.",
      }),
    );
  }
  return functions === undefined || isList(functions)
    ? rest
    : constructed(id, rest, [functions]).pipe(Effect.map((built) => built.props));
};

const plain = (env: FunctionsProps["env"]) =>
  Object.fromEntries(
    Object.entries(env ?? {}).map(([name, value]) => [
      name,
      Redacted.isRedacted(value) ? Redacted.value(value) : value,
    ]),
  );

// A publisher needs the target and project location, never the app's variables.
const assetTarget = ({ rootDir, deployment, backend }: FunctionsProps) =>
  deployment
    ? { rootDir, deployment: { deploymentName: deployment.deploymentName, url: deployment.url } }
    : { rootDir, backend };

const urlOf = (props: FunctionsProps) =>
  props.deployment !== undefined ? props.deployment.url : props.backend.url;

/** The content identity: watched files, target, data revision and variables. */
const contentHash = Effect.fn(function* (
  props: FunctionsProps,
  salt: Redacted.Redacted<string>,
  { assets, initialize }: { assets?: FunctionAssets; initialize?: InitialEnv },
) {
  const fingerprint =
    assets && props.memo !== false ? yield* assets.fingerprint(assetTarget(props)) : undefined;
  const files =
    props.memo === false
      ? undefined
      : yield* hashDirectory({
          cwd: props.rootDir,
          memo: typeof props.memo === "object" ? props.memo : {},
        });
  const app = props.app === undefined ? undefined : yield* moduleInputs(props.rootDir, props.app);
  return yield* Effect.sync(() =>
    createHash("sha256")
      .update(
        JSON.stringify({
          files,
          assets:
            fingerprint === undefined ? undefined : envHash({ fingerprint }, Redacted.value(salt)),
          initialEnv: initialize ? true : undefined,
          url: urlOf(props),
          revision: props.backend?.dataRevision,
          env: envHash(plain(props.env), Redacted.value(salt)),
          // Absent for a hand-written folder, whose files are hashed above.
          app,
          bundler: "rolldown",
        }),
      )
      .digest("hex"),
  );
});

const originOf = (url: string) => (URL.canParse(url) ? new URL(url).origin : url);

/** The project's default variables for this deployment's type, which it took on creation. */
const inheritedOf = Effect.fn(function* (deploymentName: string) {
  const { projectId, deploymentType } = yield* management.getDeployment({ deploymentName });
  const { items } = yield* management.listDefaultEnvironmentVariables({
    projectId,
    deploymentType,
  });
  return Object.fromEntries(items.map((item) => [item.name, item.value]));
});

const tokenOf = (target: PushTarget) =>
  target.kind === "cloud" ? target.deployKey : target.adminKey;

export const FunctionsProvider = () =>
  Provider.effect(
    FunctionsResource,
    Effect.gen(function* () {
      const services = yield* Effect.context<FileSystem.FileSystem | Path.Path>();

      /** A key for one push, deleted afterwards whatever happens. */
      const withPushKey = <A, E, R>(
        target: { deploymentName: string; url: string },
        use: (target: PushTarget) => Effect.Effect<A, E, R>,
      ) =>
        Effect.acquireUseRelease(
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
          ({ deployKey }) => use({ kind: "cloud", url: target.url, deployKey }),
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

      const withTarget = <A, E, R>(
        props: FunctionsProps,
        use: (target: PushTarget) => Effect.Effect<A, E, R>,
      ) =>
        props.deployment !== undefined
          ? withPushKey(props.deployment, use)
          : use({ kind: "selfHosted", url: props.backend.url, adminKey: props.backend.adminKey });

      return {
        diff: Effect.fn(function* ({ fqn, news, olds, output, newBindings }) {
          if (output === undefined) return undefined;
          const props = "rootDir" in news ? news : undefined;
          // Names are known even when another property (e.g. the target URL)
          // is an Output. Never inspect the keys of an unresolved env object.
          const removed =
            props && isResolved(props.env) ? removedEnvNames(output.envNames, props.env ?? {}) : [];
          const deletes = removed.map((name) => ({
            name: "environment variable " + name,
            type: "Convex.EnvironmentVariable",
          }));
          if (olds?.app && props && isResolved(props.app) && props.app) {
            const names = new Set(props.app.components?.map((c) => c.name));
            for (const { name } of olds.app.components ?? []) {
              if (!names.has(name))
                deletes.push({ name: "component " + name, type: "Convex.Component" });
            }
          }
          const update = { action: "update" as const, ...(deletes.length ? { deletes } : {}) };
          if (!isResolved(news) || !isResolved(newBindings))
            return deletes.length ? update : undefined;
          // Another deployment or backend: a new resource there, and the old
          // one removes its variables from the old target.
          if (originOf(urlOf(news)) !== output.url) return { action: "replace" } as const;
          if (news.memo === false || deletes.length) return update;
          const hooks = yield* extensions(fqn, newBindings);
          const hash = yield* contentHash(news, output.salt, hooks).pipe(Effect.provide(services));
          return { action: hash === output.hash ? "noop" : "update" } as const;
        }),
        read: Effect.fn(function* ({ output }) {
          return output;
        }),
        reconcile: Effect.fn(function* ({ fqn, news, output, session, bindings }) {
          const salt =
            output?.salt ??
            Redacted.make(yield* Effect.sync(() => randomBytes(32).toString("hex")));
          const hooks = yield* extensions(fqn, bindings);
          const managedEnv = plain(news.env);
          // Hashed before the push: a file that changes while the push runs
          // makes the next plan push again.
          const hash = yield* contentHash(news, salt, hooks).pipe(Effect.provide(services));

          const url = yield* withTarget(news, (target) =>
            Effect.gen(function* () {
              const on = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
                effect.pipe(
                  Effect.provide(fromDeployment({ url: target.url, token: tokenOf(target) })),
                );
              const write = (changes: ReadonlyArray<EnvChange>) =>
                on(deployment.updateEnvironmentVariables({ changes: [...changes] }));

              // Observe the deployment, never `output`: someone may have changed a value.
              const { environmentVariables: observed } = yield* on(
                deployment.listEnvironmentVariables({}),
              );
              // Names set on another target are not ours here.
              const managed =
                output !== undefined && output.url === originOf(target.url) ? output.envNames : [];
              const { initialize } = hooks;
              const initial = initialize
                ? yield* Effect.try({
                    try: () => initialize(new Set(Object.keys(observed))),
                    catch: (error) =>
                      new InvalidConvexProject({
                        path: fqn,
                        message:
                          error instanceof Error
                            ? error.message
                            : "Could not initialize variables.",
                      }),
                  })
                : {};
              for (const name of Object.keys(initial)) {
                if (
                  Object.hasOwn(observed, name) ||
                  Object.hasOwn(managedEnv, name) ||
                  managed.includes(name)
                )
                  return yield* new InvalidConvexProject({
                    path: fqn,
                    message: "Cannot initialize an existing or managed variable: " + name,
                  });
              }
              const desired = { ...managedEnv, ...initial };
              let plan = planEnvSync(observed, desired, managed);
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

              const prepared = hooks.assets
                ? yield* hooks.assets.prepare(assetTarget(news))
                : undefined;
              if (plan.before.length > 0) {
                yield* session.note(`Setting ${plan.before.length} environment variables...`);
                yield* write(plan.before);
              }

              const push = (first: boolean) =>
                pushCode({
                  rootDir: news.rootDir,
                  request: buildPushRequest({ appDir: news.rootDir, spec: news.app }),
                  target,
                  secrets: [...collectRedactedSecrets(news.env), ...Object.values(initial)],
                  skipLargeIndexesCheck: news.skipLargeIndexesCheck ?? false,
                  allowUnstagingSchema: news.allowUnstagingSchema ?? false,
                  // Keep the deployment in step with state: the push error is
                  // the one to report, so a failed undo is only logged.
                  undo:
                    !first || plan.restore.length === 0
                      ? Effect.void
                      : on(deployment.listEnvironmentVariables({})).pipe(
                          Effect.flatMap(({ environmentVariables: current }) => {
                            // Convex has no compare-and-swap. Never restore a value
                            // that another writer has already changed or deleted.
                            const safe = plan.restore.filter(
                              ({ name }) => current[name] === desired[name],
                            );
                            return safe.length === 0 ? Effect.void : write(safe);
                          }),
                          Effect.catch((error) =>
                            Effect.logWarning(
                              `Could not put the environment variables of ${target.url} back after the failed push (${error.message}). Deploy again.`,
                            ),
                          ),
                        ),
                }).pipe(Effect.provide(services));

              yield* session.note("Pushing functions...");
              yield* push(true);
              if (prepared?.afterInstall) {
                // The first push committed. Its code may rely on the new variables.
                yield* prepared.afterInstall;
                yield* push(false);
              }
              if (prepared) yield* prepared.afterPush;

              // The new code no longer needs these. If Convex refuses, state
              // keeps the old names and the next deploy tries again.
              if (plan.after.length > 0) {
                yield* session.note(`Removing ${plan.after.length} environment variables...`);
                yield* write(plan.after);
              }
              return originOf(target.url);
            }).pipe(Effect.scoped),
          );

          return { url, envNames: Object.keys(managedEnv).toSorted(), hash, salt };
        }),
        // Variables live on their deployment and go with it.
        list: () => Effect.succeed([]),
        delete: Effect.fn(function* ({ olds, output, session }) {
          const changes = output.envNames.map((name) => ({ name, value: null }));
          if (changes.length === 0) return;
          const update = deployment.updateEnvironmentVariables({ changes });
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
            // Convex won't remove a variable the pushed auth config reads. That
            // can't block a destroy, and the deployment usually goes next.
            Effect.catchTag("AuthConfigMissingEnvironmentVariable", () =>
              session.note("Left variables in place: the pushed auth config reads them."),
            ),
          );
        }),
      };
    }),
  );

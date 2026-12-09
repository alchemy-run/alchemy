import { createHash, randomBytes } from "node:crypto";
import { existsSync, realpathSync } from "node:fs";
import { dirname, join, resolve as resolvePath } from "node:path";
import { fileURLToPath } from "node:url";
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
import * as Clock from "effect/Clock";
import type { ConfigError } from "effect/Config";
import * as ConfigProvider from "effect/ConfigProvider";
import type * as Context from "effect/Context";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import type * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import type * as Path from "effect/Path";
import * as Redacted from "effect/Redacted";
import type * as Scope from "effect/Scope";
import type { AuthConfig } from "./AuthConfig.ts";
import { type AnyComponent, type ComponentsByName, isLocalComponent } from "./Component.ts";
import { fromDeployment } from "./Credentials.ts";
import type { ConvexCronJobs, CronJob } from "./CronJob.ts";
import type { ServedHttpModule } from "./HttpModule.ts";
import { adoptionAllowed } from "./internal/adopt.ts";
import { InvalidConvexProject } from "./internal/bundle/errors.ts";
import { buildPushRequest } from "./internal/bundle/pushRequest.ts";
import { GONE, onDeployment } from "./internal/deployment.ts";
import { type EnvChange, envHash, planEnvSync } from "./internal/env.ts";
import { folderPushRequest } from "./internal/layers/folder.ts";
import {
  type AppSpec,
  type BundlerOptions,
  type ComponentInput,
  describeModules,
  folderOnly,
  implementedPaths,
  type ModuleInput,
  type NodeOptions,
} from "./internal/layers/modules.ts";
import { rolldownPushRequest } from "./internal/layers/rolldown.ts";
import { pushCode, type PushTarget } from "./internal/push.ts";
import { createOnce } from "./internal/retry.ts";
import {
  type AnyFunctionModule,
  type FunctionPaths,
  isModule,
  isServedModule,
  type ModulesByName,
} from "./Module.ts";
import { isModuleFile, type ModuleFile } from "./ModuleFile.ts";
import type { Providers } from "./Providers.ts";
import type { DeclarationServices } from "./Serve.ts";
import type { ConvexSchema, Table } from "./Table.ts";

export {
  BundleFailed,
  ConvexPackageNotFound,
  EsbuildNotFound,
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
   * ignored by git in `rootDir`, plus the nearest lockfile.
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
   * An app without a `convex/` folder, as plain data: what `modules`,
   * `schema`, `crons`, `http`, `auth`, `components`, `node` and `bundler` of
   * {@link FunctionsDeclaration} hold. Alchemy writes the modules of the
   * push from it.
   * @internal
   */
  app?: AppSpec;
  /**
   * How the push request of an app without a `convex/` folder is made.
   * `"rolldown"` bundles with Alchemy's bundler, from memory. `"folder"`
   * writes the app to `<rootDir>/.alchemy/convex/<id>/app` and bundles that
   * folder with Convex's bundler. An app with a component from a package or
   * with `node.externalPackages` needs Convex's bundler: `"rolldown"` stops
   * the deploy for it.
   * @default "rolldown", and "folder" with a prop that needs Convex's bundler
   */
  via?: "folder" | "rolldown";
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
  never,
  Providers
>;

/**
 * Sets a deployment's environment variables, then bundles and pushes its
 * Convex functions. Skips the push when nothing changed.
 *
 * Needs `convex` installed in or above `rootDir`: the bundle is made with that
 * package's esbuild, as `convex deploy` makes it. No `convex` command runs.
 * Runs on the deploying machine.
 *
 * @see https://docs.convex.dev/production/hosting
 *
 * ### Pushing Functions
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
 * `UnsupportedConvexVersion`. The push request was compared with the request
 * of `convex deploy` for 1.48.0, 1.49.0 and 1.51.1. With a newer version the
 * deploy logs a warning, because the request can differ.
 *
 * ### Environment Variables
 * New and changed values are set before the push, because `auth.config.ts`
 * may read them. A name you remove is deleted after the push succeeds, so one
 * deploy can stop reading a variable and drop it. If the push fails, the
 * variables go back to their earlier values.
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
 * ### Failed Pushes
 * Convex makes the new code live in one last request. A failure before it,
 * such as `CodePushFailed`, `SchemaValidationFailed` when documents do not
 * match the new schema, or `ConcurrentPush` when another push ran at the
 * same time, leaves the earlier code running and puts the variables back.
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
 * ### An App Without a `convex/` Folder
 * `modules` takes the files of functions as classes made with
 * `Convex.Module`, each under the name of its Convex module. `schema`,
 * `crons`, `http`, `auth`, `components`, `node` and `bundler` stand for the
 * other files of the functions folder and for `convex.json`. Alchemy writes
 * the modules of the push from them, and one push takes them all. `rootDir`
 * must then hold no `convex/` folder: the deploy stops if it does.
 *
 * **Example:** Two modules, the schema and a scheduled job
 * ```typescript
 * yield* Convex.Functions("Functions", {
 *   deployment,
 *   modules: { messages: MessagesModule, digest: DigestModule },
 *   schema: [Messages],
 *   crons: {
 *     tick: Convex.cronJob(Duration.hours(1), AddMessage, { channel: "general", body: "tick" }),
 *   },
 * });
 * ```
 *
 * **Example:** HTTP routes and an auth provider
 * ```typescript
 * yield* Convex.Functions("Functions", {
 *   deployment,
 *   modules: { messages: MessagesModule },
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
 * `components` takes each component under the name that the app mounts it
 * under. A component that the app defines has the props of the app:
 * `modules`, `schema` and `crons`. Its tables are its own, and the app calls
 * its functions with `run` and their declarations. A component from a
 * package has `from`, and the app calls its functions by reference.
 *
 * **Example:** A component of the app, and one from a package
 * ```typescript
 * const Audit = Convex.Component()("audit", {
 *   schema: [Entries],
 *   modules: { log: LogModule },
 * });
 * const Counter = Convex.Component<ComponentApi>()("shardedCounter", {
 *   from: "@convex-dev/sharded-counter/convex.config",
 * });
 *
 * yield* Convex.Functions("Functions", {
 *   deployment,
 *   modules: { messages: MessagesModule },
 *   components: { audit: Audit, shardedCounter: Counter },
 * });
 * ```
 *
 * ### Files That Already Hold Convex Functions
 * An entry of `modules` can be a file whose exports are Convex functions,
 * made with `Convex.moduleFile`: a hand-written file, or the output of a
 * library on top of Convex. `http` takes a file whose default export is
 * Convex's `HttpRouter`. `schema` takes Convex's own schema and `crons`
 * Convex's own list of jobs, as values. Alchemy does not run such a file at
 * deploy, so it sets no variable for it.
 *
 * **Example:** Hand-written Convex files, pushed without a `convex/` folder
 * ```typescript
 * import schema from "./src/schema.ts";
 * import crons from "./src/crons.ts";
 *
 * yield* Convex.Functions("Functions", {
 *   deployment,
 *   schema,
 *   crons,
 *   modules: {
 *     messages: Convex.moduleFile(import.meta.resolve("./src/messages.ts")),
 *     digest: Convex.moduleFile(import.meta.resolve("./src/digest.ts"), { runtime: "node" }),
 *   },
 *   http: Convex.moduleFile(import.meta.resolve("./src/http.ts")),
 * });
 * ```
 *
 * The modules are bundled with Alchemy's bundler. An app with a component
 * from a package or with `node.externalPackages` needs Convex's own bundler:
 * Alchemy writes the app to `<rootDir>/.alchemy/convex/<id>/app` and bundles
 * that folder, and the deploy logs a warning that says so. `via` picks the
 * way by hand.
 *
 * @resource
 * @product Functions
 */
const FunctionsResource = Resource<Functions>("Convex.Functions");

/** The Layer of declared functions whose constructors bind resources. See {@link FunctionsDeclaration}. */
export type FunctionsLayer = Layer.Layer<any, ConfigError, DeclarationServices>;

/**
 * What `Convex.Functions` takes: the props of the resource, with the Layer of
 * an app that has a hand-written `convex/` folder (`functions`), or the parts
 * of an app without one (`modules` and its siblings).
 */
export type FunctionsDeclaration<
  Modules = Record<string, AnyFunctionModule | ModuleFile>,
  Components = Record<string, AnyComponent>,
> = Omit<InputProps<FunctionsProps>, "rootDir" | "app"> & {
  /**
   * Folder holding the app's `convex/` directory and a `package.json` listing
   * `convex`. An app without a `convex/` folder can omit it: it is then the
   * folder of the nearest `package.json` above the file of the first class in
   * `modules`, or of the class in `http`.
   */
  rootDir?: InputProps<FunctionsProps>["rootDir"];
  /**
   * The Layer that implements the app's declared functions, when their
   * constructors bind other resources, such as an action that sends to an
   * SQS queue. Alchemy runs the constructors at deploy, creates what each
   * binding needs, and sets the variables the binding reads on the
   * deployment. `Config` a constructor reads is set there too.
   *
   * Pass the same Layer the app serves. Constructors that bind nothing
   * don't need it.
   */
  functions?: FunctionsLayer;
  /**
   * The files of functions of an app without a `convex/` folder: each a
   * class made with `Convex.Module`, under the name of its Convex module,
   * such as `messages` or `"stats/channels"`. The paths of a class's
   * functions start with that name. One push takes them all, with the other
   * props of the app, because a push replaces every module of the
   * deployment. Alchemy builds the Layer of each module at deploy, as it does
   * for `functions`, and bundles each module from the file of its class, for
   * the runtime that the class names.
   *
   * An entry can also be a file that already holds Convex functions, made
   * with `Convex.moduleFile`. Alchemy bundles that file and does not run it
   * at deploy.
   */
  modules?: ModulesByName<Modules>;
  /**
   * `schema.ts` of an app without a `convex/` folder: every table of the
   * app, or Convex's own schema, which `defineSchema` returns. Alchemy
   * writes the schema module from it at deploy. No file of the app is
   * bundled for it.
   */
  schema?: ReadonlyArray<Table<any, any, any>> | ConvexSchema;
  /**
   * `crons.ts` of an app without a `convex/` folder: every scheduled job,
   * made with `Convex.cronJob`, under its name. The function of a job is one
   * that a class in `modules` lists. A job is data: its name, its schedule,
   * the path of its function and the encoded arguments are a part of this
   * resource's props, and so of the state.
   *
   * It also takes Convex's own list of jobs, which `cronJobs()` returns.
   * Alchemy reads the same data from it.
   */
  // `modules` alone says what the modules are: a job names no module into being.
  crons?: NoInfer<Readonly<Record<string, CronJob<FunctionPaths<Modules>>>>> | ConvexCronJobs;
  /**
   * `http.ts` of an app without a `convex/` folder: the class made with
   * `Convex.HttpModule`, or a file whose default export is Convex's
   * `HttpRouter`, made with `Convex.moduleFile`.
   */
  http?: ServedHttpModule | ModuleFile;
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
   * that the app mounts, made with `Convex.Component`, under its name. A
   * component comes from a package, or the app defines it with `modules`,
   * `schema` and `crons` of its own. An app with a component from a package
   * is pushed through a generated folder and Convex's own bundler.
   */
  components?: ComponentsByName<Components>;
  /**
   * The `node` object of `convex.json`, for an app without a `convex/`
   * folder. With `externalPackages` the app is pushed through a generated
   * folder and Convex's own bundler.
   */
  node?: NodeOptions;
  /** The `bundler` object of `convex.json`, for an app without a `convex/` folder. */
  bundler?: BundlerOptions;
};

/** The folder of the nearest `package.json` above the file `main`, a path or a `file:` URL. */
const packageDirOf = (main: string) =>
  Effect.sync(() => {
    const file = realpathSync(main.startsWith("file:") ? fileURLToPath(main) : resolvePath(main));
    let dir = dirname(file);
    while (!existsSync(join(dir, "package.json")) && dirname(dir) !== dir) dir = dirname(dir);
    return dir;
  });

/**
 * The props for an app without a `convex/` folder. Builds the Layer of each
 * module as {@link constructed} does, and records what the app holds as the
 * `app` prop.
 */
const fromModules = (id: string, props: FunctionsDeclaration) =>
  Effect.gen(function* () {
    const {
      modules: named = {},
      schema,
      crons,
      http,
      auth,
      components,
      node,
      bundler,
      functions,
      ...rest
    } = props;
    const entries: ReadonlyArray<{
      readonly name: string;
      readonly module: AnyFunctionModule | ModuleFile;
    }> = Object.entries(named).map(([name, module]) => ({ name, module }));
    if (
      [props.modules, schema, crons, http, auth, components].every((prop) => prop === undefined)
    ) {
      return yield* new InvalidConvexProject({
        path: node === undefined ? "bundler" : "node",
        message:
          "`node` and `bundler` are for an app that is given by `modules`. A hand-written `convex/` folder has them in its `convex.json`.",
      });
    }
    if (functions !== undefined) {
      return yield* new InvalidConvexProject({
        path: "functions",
        message:
          "`functions` is the Layer of an app with a hand-written `convex/` folder. It cannot be used with `modules`, `schema`, `crons`, `http`, `auth`, `components`, `node` or `bundler`: each class in `modules` has its own Layer.",
      });
    }
    // The types of `modules` say the same. A value can reach it by another way.
    const stray = entries.find(
      ({ module }) => !isModuleFile(module) && !(isModule(module) && module.kind === "functions"),
    );
    if (stray !== undefined) {
      return yield* new InvalidConvexProject({
        path: "modules",
        message: `\`modules\` holds under "${stray.name}" a value that is not made with \`Convex.Module\` or \`Convex.moduleFile\`. Pass the HTTP routes as \`http\`.`,
      });
    }
    // A class has a Layer to build. A file made with `Convex.moduleFile`, or a
    // class that serves functions from elsewhere, is not run at deploy.
    const modules = entries.flatMap(({ name, module }) =>
      isModuleFile(module) || isServedModule(module) ? [] : [{ name, module }],
    );
    // A component that the app defines has modules of its own, with their own Layers.
    const mounted = Object.entries(components ?? {}).map(([key, component]) => ({
      key,
      component,
      modules: isLocalComponent(component)
        ? Object.entries(component.modules).map(([name, module]) => ({ name, module }))
        : [],
    }));
    const built = yield* constructed(
      id,
      rest,
      [...modules, ...mounted.flatMap((component) => component.modules)].map(
        ({ module }) => module.layer,
      ),
    );
    let next = 0;
    const implemented = <M extends { readonly name: string }>(module: M) => {
      const index = next++;
      return {
        ...module,
        implemented: implementedPaths(built.keys[index] ?? []),
        bound: built.bound[index] ?? [],
      };
    };
    const ofClasses = modules.map(implemented);
    // In the order of `modules`.
    const ofApp = entries.flatMap(({ name, module }): ReadonlyArray<ModuleInput> => {
      if (isModuleFile(module)) return [{ name, file: module }];
      if (isServedModule(module)) return [{ name, served: module }];
      const built = ofClasses.find((other) => other.name === name);
      return built === undefined ? [] : [built];
    });
    const componentInputs: Array<ComponentInput> = [];
    for (const { key, component, modules: listed } of mounted) {
      if (!isLocalComponent(component)) {
        componentInputs.push({ key, component });
        continue;
      }
      const ofComponent = listed.map(implemented);
      // Convex gives a component none of the variables of the deployment.
      const binding = ofComponent.find((module) => module.bound.length > 0);
      if (binding !== undefined) {
        return yield* new InvalidConvexProject({
          path: `components.${key}.modules.${binding.name}`,
          message: `The Layer of the module "${binding.name}" of the component "${key}" reads \`Config\` or binds a resource at deploy (${binding.bound.join(", ")}). Alchemy sets such a value as a variable of the deployment, and a component reads no variable of the deployment. Read it in a function of the app, and pass it to the component as an argument.`,
        });
      }
      componentInputs.push({
        key,
        component,
        part: { modules: ofComponent, schema: component.schema, crons: component.crons },
      });
    }
    const app = yield* describeModules({
      modules: ofApp,
      schema,
      crons,
      http,
      auth,
      components: components === undefined ? undefined : componentInputs,
      node,
      bundler,
    });
    // The folder of the app comes from a class or a file of `modules`, or from `http`.
    const anchor = entries[0]?.module ?? http;
    const rootDir =
      rest.rootDir ?? (anchor === undefined ? undefined : yield* packageDirOf(anchor.main));
    if (rootDir === undefined) {
      return yield* new InvalidConvexProject({
        path: "rootDir",
        message:
          "There is no `Convex.Module` and no `http`, so no file says where the app is. Pass `rootDir`: the folder with the `package.json` that lists `convex`.",
      });
    }
    // What only Convex's own bundler does goes through the generated folder.
    const needsFolder = folderOnly(app);
    if (rest.via === "rolldown" && needsFolder.length > 0) {
      return yield* new InvalidConvexProject({
        path: "via",
        message: `\`via: "rolldown"\` cannot push ${needsFolder.join(" and ")}: only Convex's bundler does that. Remove \`via\`, and the push goes through a generated folder and Convex's bundler.`,
      });
    }
    const via = rest.via ?? (needsFolder.length > 0 ? "folder" : "rolldown");
    if (rest.via === undefined && via === "folder") {
      yield* Effect.logWarning(
        `${id}: ${needsFolder.join(" and ")} need Convex's bundler, so this push goes through a generated folder and not through Alchemy's bundler.`,
      );
    }
    return {
      ...built.props,
      rootDir,
      via,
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
  rest: Omit<FunctionsDeclaration, "functions" | "modules">,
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
          "Pass `rootDir`: the folder with the app's `convex/` folder and the `package.json` that lists `convex`. Only an app that is given by `modules` can omit it.",
      }),
    );
  }
  return functions === undefined
    ? rest
    : constructed(id, rest, [functions]).pipe(Effect.map((built) => built.props));
};

export const Functions = Object.assign((id: string, props: FunctionsDeclaration) => {
  const { modules, schema, crons, http, auth, components, node, bundler } = props;
  const byName = [modules, schema, crons, http, auth, components, node, bundler].some(
    (prop) => prop !== undefined,
  );
  return FunctionsResource(
    id,
    // A declaration's Layer never reaches state: only its bound variables do.
    (byName ? fromModules(id, props) : fromFolder(id, props)) as InputProps<FunctionsProps>,
  );
}, FunctionsResource) as typeof FunctionsResource &
  (<const Id extends string, const Modules, const Components>(
    id: Id,
    props: FunctionsDeclaration<Modules, Components>,
  ) => Effect.Effect<Functions, never, Providers>);

const plain = (env: FunctionsProps["env"]) =>
  Object.fromEntries(
    Object.entries(env ?? {}).map(([name, value]) => [
      name,
      Redacted.isRedacted(value) ? Redacted.value(value) : value,
    ]),
  );

const secretsOf = (env: FunctionsProps["env"]) =>
  Object.values(env ?? {}).flatMap((value) =>
    Redacted.isRedacted(value) ? [Redacted.value(value)] : [],
  );

const urlOf = (props: FunctionsProps) =>
  props.deployment !== undefined ? props.deployment.url : props.backend.url;

/** The content identity: watched files, target, data revision and variables. */
const contentHash = Effect.fn(function* (props: FunctionsProps, salt: Redacted.Redacted<string>) {
  const files =
    props.memo === false
      ? undefined
      : yield* hashDirectory({
          cwd: props.rootDir,
          memo: typeof props.memo === "object" ? props.memo : {},
        });
  return yield* Effect.sync(() =>
    createHash("sha256")
      .update(
        JSON.stringify({
          files,
          url: urlOf(props),
          revision: props.backend?.dataRevision,
          env: envHash(plain(props.env), Redacted.value(salt)),
          // Absent for a hand-written folder, whose files are hashed above.
          app: props.app,
          via: props.via,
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
        diff: Effect.fn(function* ({ news, output }) {
          if (output === undefined || !isResolved(news)) return undefined;
          // Another deployment or backend: a new resource there, and the old
          // one removes its variables from the old target.
          if (originOf(urlOf(news)) !== output.url) return { action: "replace" } as const;
          if (news.memo === false) return { action: "update" } as const;
          const hash = yield* contentHash(news, output.salt).pipe(Effect.provide(services));
          return { action: hash === output.hash ? "noop" : "update" } as const;
        }),
        read: Effect.fn(function* ({ output }) {
          return output;
        }),
        reconcile: Effect.fn(function* ({ fqn, news, output, session }) {
          const salt =
            output?.salt ??
            Redacted.make(yield* Effect.sync(() => randomBytes(32).toString("hex")));
          const desired = plain(news.env);
          // Hashed before the push: a file that changes while the push runs
          // makes the next plan push again.
          const hash = yield* contentHash(news, salt).pipe(Effect.provide(services));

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

              if (plan.before.length > 0) {
                yield* session.note(`Setting ${plan.before.length} environment variables...`);
                yield* write(plan.before);
              }

              yield* session.note("Pushing functions...");
              const { app } = news;
              yield* pushCode({
                rootDir: news.rootDir,
                request: Effect.gen(function* () {
                  if (app === undefined) return yield* buildPushRequest({ appDir: news.rootDir });
                  // An app without a `convex/` folder: Alchemy writes its modules.
                  const generated = {
                    spec: app,
                    rootDir: news.rootDir,
                    // The folder of the output has the name of the resource.
                    name: fqn.replaceAll(/[^A-Za-z0-9_-]+/g, "__"),
                  };
                  return news.via === "folder"
                    ? yield* folderPushRequest(generated)
                    : yield* rolldownPushRequest(generated);
                }),
                target,
                secrets: secretsOf(news.env),
                skipLargeIndexesCheck: news.skipLargeIndexesCheck ?? false,
                allowUnstagingSchema: news.allowUnstagingSchema ?? false,
                // Keep the deployment in step with state: the push error is
                // the one to report, so a failed undo is only logged.
                undo:
                  plan.restore.length === 0
                    ? Effect.void
                    : write(plan.restore).pipe(
                        Effect.catch((error) =>
                          Effect.logWarning(
                            `Could not put the environment variables of ${target.url} back after the failed push (${error.message}). Deploy again.`,
                          ),
                        ),
                      ),
              }).pipe(Effect.provide(services));

              // The new code no longer needs these. If Convex refuses, state
              // keeps the old names and the next deploy tries again.
              if (plan.after.length > 0) {
                yield* session.note(`Removing ${plan.after.length} environment variables...`);
                yield* write(plan.after);
              }
              return originOf(target.url);
            }),
          );

          return { url, envNames: Object.keys(desired).toSorted(), hash, salt };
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

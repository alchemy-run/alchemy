import * as auth0 from "@distilled.cloud/auth0";
import { Unowned } from "alchemy/AdoptPolicy";
import * as Bundle from "alchemy/Bundle/Bundle";
import { parsePackageRootFromSpecifier } from "alchemy/Bundle/InstalledPackages";
import * as TempRoot from "alchemy/Bundle/TempRoot";
import { isResolved, stripEffects } from "alchemy/Diff";
import type { InputProps, PropsInput } from "alchemy/Input";
import * as Output from "alchemy/Output";
import { createPhysicalName } from "alchemy/PhysicalName";
import { Platform, type PlatformProps } from "alchemy/Platform";
import * as Provider from "alchemy/Provider";
import type { Resource, ResourceBinding } from "alchemy/Resource";
import {
  envString,
  packEnvValueKeepRedacted,
  unpackEnvValue,
  type BaseRuntimeContext,
  type RuntimeContext,
} from "alchemy/RuntimeContext";
import { Stack } from "alchemy/Stack";
import type { Stage } from "alchemy/Stage";
import { reveal, toRedacted } from "alchemy/Util/Redaction";
import { sha256 } from "alchemy/Util/sha256";
import type * as SecureRandom from "effect/crypto/SecureRandom";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import type * as HttpClient from "effect/http/HttpClient";
import * as Path from "effect/Path";
import * as Redacted from "effect/Redacted";
import * as Schedule from "effect/Schedule";
import type * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import { ActionSecrets } from "./internal/ActionSecrets.ts";
import { ProtectedAuth0Object } from "./internal/Tenant.ts";
import { hasPhysicalNameShape } from "./Ownership.ts";
import type { Providers } from "./Providers.ts";

/**
 * An Auth0 Actions trigger: the flow an Action runs in. Trigger-bound
 * triggers (`post-login`, `credentials-exchange`, `pre-user-registration`,
 * `post-user-registration`, `post-change-password`, `send-phone-message`,
 * `password-reset-post-challenge`, `custom-phone-provider`,
 * `custom-email-provider`) run the Actions bound to them in order.
 * Entity-bound triggers (`custom-token-exchange`, `event-stream`,
 * `password-hash-migration`) run the Action another object references.
 */
export type ActionTriggerId = auth0.ActionTriggerTypeEnum | (string & {});

/** The trigger an Action targets, with an optional trigger version. */
export interface ActionTriggerRef {
  /** Trigger ID, e.g. `post-login` or `credentials-exchange`. */
  id: ActionTriggerId;
  /**
   * Trigger version, e.g. `v3`. Updates in place.
   * @default the trigger's current version
   */
  version?: string;
}

export interface ActionProps<
  Env extends Record<string, any> = Record<string, any>,
> extends PlatformProps {
  /**
   * Name of the Action, unique in the tenant. Updates in place. Alchemy
   * recognizes the Actions it created by their generated name, so an
   * Action with a custom name is never listed by `alchemy nuke`.
   * At most 63 characters.
   * @default `${app}-${id}-${stage}-<suffix>`
   */
  name?: string;
  /**
   * The trigger the Action runs on: a trigger ID (`"post-login"`) or
   * `{ id, version }`. An Action targets exactly one trigger. Changing the
   * trigger ID replaces the Action; changing the version updates it in
   * place.
   */
  trigger: ActionTriggerId | ActionTriggerRef;
  /**
   * The handler file. Alchemy bundles it into one CommonJS file and
   * uploads it as the Action's code (at most 100 KB). An async Action's file
   * exports the trigger's handler, named `onExecute` followed by the trigger
   * in PascalCase: `onExecutePostLogin`, `onExecuteCredentialsExchange`,
   * `onExecutePreUserRegistration`, `onExecutePostUserRegistration`,
   * `onExecutePostChangePassword`, `onExecuteSendPhoneMessage`, … (see the
   * Auth0 docs of the trigger). An effectful Action's `main` is its own file
   * (`import.meta.url`), and its program returns the handler under that
   * name. Packages listed in {@link dependencies} are left as imports for
   * Auth0 to install.
   */
  main: string;
  /**
   * Node runtime the Action runs on, e.g. `node22` or `node18-actions`.
   * Updates in place.
   * @default the trigger's default runtime (`node22`)
   */
  runtime?: string;
  /**
   * npm packages Auth0 installs for the Action, as `name@version`
   * (`"jose@5.9.6"`, `"@scope/pkg@1.0.0"`). A package without a version is
   * installed at `latest`. Imports of these packages stay out of the bundle.
   * An effectful Action also gets `effect`, at the version installed beside
   * {@link main}, unless it is listed here, and `@distilled.cloud/core` and
   * `@distilled.cloud/auth0` where they resolve beside {@link main} (the
   * Management API bindings' protocol, most of their 100 KB otherwise).
   */
  dependencies?: string[];
  /**
   * Secrets of the Action, readable in the handler as `event.secrets.KEY`.
   * Values are strings, `Redacted` strings (kept secret: Auth0 never
   * returns a secret's value), `Config` values, or Outputs of other
   * resources; anything else is sent as JSON. {@link InferEnv} types
   * `event.secrets` from these keys.
   */
  env?: Env;
  /**
   * {@link ActionModule} versions the Action imports (Early Access), e.g.
   * `[{ moduleId: helpers.moduleId, moduleVersionId: helpers.latestVersionId }]`.
   * The list replaces the Action's modules as a whole. When it is left out,
   * the Action's modules are left as they are (unless an earlier deploy set
   * them, then they are removed).
   */
  modules?: ActionModuleRef[];
  /**
   * Whether to bind the Action to its trigger, so the trigger's flow runs
   * it. Alchemy appends it after the Actions already bound there and never
   * changes their order. Only trigger-bound triggers take bindings; on an
   * entity-bound trigger the Action is referenced by another object and
   * this has no effect.
   * @default true
   */
  bind?: boolean;
  /**
   * Bundler overrides for {@link main}: rolldown `input`/`output` options
   * and the pure-annotation and analyzer options.
   */
  bundle?: Bundle.BundleConfig;
}

/** A version of an {@link ActionModule} an Action imports. */
export interface ActionModuleRef {
  /** ID of the module (an `ActionModule`'s `moduleId`). */
  moduleId: string;
  /** ID of the module version (an `ActionModule`'s `latestVersionId`). */
  moduleVersionId: string;
}

/** What a binding attaches to an Action: secrets, merged under its `env`. */
export interface ActionBinding {
  env?: Record<string, unknown>;
}

export interface ActionAttributes {
  /** ID of the Action. */
  actionId: string;
  /** Name of the Action. */
  name: string;
  /** The trigger the Action targets. */
  trigger: { id: string; version: string | undefined };
  /** ID of the deployed version, or `undefined` before the first deploy. */
  deployedVersionId: string | undefined;
  /** Number of the deployed version (1, 2, …). */
  deployedVersionNumber: number | undefined;
  /** Build status of the Action's current draft (`built` once deployable). */
  status: string | undefined;
  /** Node runtime of the Action. */
  runtime: string | undefined;
  /** SHA-256 of the uploaded code. */
  codeHash: string;
  /**
   * SHA-256 of the secrets' names and values Alchemy last sent, salted with
   * the Action's name. Auth0 never returns secret values, so a change is
   * detected against this hash.
   */
  secretsHash: string | undefined;
}

/** Props for {@link Action.lookup}: find an Action this stack doesn't manage. */
export type ActionLookup =
  | {
      /** The Action's ID. */
      actionId: string;
    }
  | {
      /** The Action's name (exact match). */
      name: string;
    };

export type Action<Env extends Record<string, any> = Record<string, any>> = Resource<
  "Auth0.Action",
  ActionProps<Env>,
  ActionAttributes,
  ActionBinding,
  Providers,
  ActionLookup
>;

/** Auth0's view of the tenant an Action runs in. */
export interface ActionTenant {
  /** The tenant's name. */
  readonly id: string;
}

/** The request that started the flow. */
export interface ActionRequest {
  /** The caller's IP address. */
  readonly ip: string;
  /** The hostname the request was sent to. */
  readonly hostname?: string;
  /** The caller's user agent. */
  readonly user_agent?: string;
  /**
   * The parameters of the request's body. Auth0 sends it only in the
   * client-credentials (`credentials-exchange`) and refresh-token flows.
   */
  readonly body?: Readonly<Record<string, unknown>>;
}

/** The application of the flow. */
export interface ActionClient {
  /** The application's client ID. */
  readonly client_id: string;
  /** The application's name. */
  readonly name: string;
  /** The application's `client_metadata`. */
  readonly metadata: Readonly<Record<string, string>>;
}

/**
 * The `event` of a `credentials-exchange` Action: a Machine to Machine
 * application exchanging its credentials for an access token.
 * @see https://auth0.com/docs/customize/actions/explore-triggers/machine-to-machine-trigger/credentials-exchange-event-object
 */
export interface CredentialsExchangeEvent {
  readonly accessToken: {
    /** Custom claims already set on the token. */
    readonly customClaims: Readonly<Record<string, unknown>>;
    /** Scopes the token is issued with. */
    readonly scope: ReadonlyArray<string>;
  };
  readonly client: ActionClient;
  readonly request: ActionRequest;
  /** The API the token is for. */
  readonly resource_server: { readonly identifier: string };
  /** The Action's secrets: strings, by name. */
  readonly secrets: Readonly<Record<string, string>>;
  readonly tenant: ActionTenant;
  readonly transaction?: { readonly requested_scopes: ReadonlyArray<string> };
}

/**
 * The `api` of a `credentials-exchange` Action.
 * @see https://auth0.com/docs/customize/actions/explore-triggers/machine-to-machine-trigger/credentials-exchange-api-object
 */
export interface CredentialsExchangeApi {
  readonly access: {
    /** Refuse the token, answering the caller with `code` and `reason`. */
    deny(code: string, reason: string): CredentialsExchangeApi;
  };
  readonly accessToken: {
    /** Set a claim on the access token. */
    setCustomClaim(name: string, value: unknown): CredentialsExchangeApi;
  };
}

/**
 * The `event` of a `post-login` Action: a user logged in.
 * @see https://auth0.com/docs/customize/actions/explore-triggers/signup-and-login-triggers/login-trigger/post-login-event-object
 */
export interface PostLoginEvent {
  readonly client: ActionClient;
  readonly connection: {
    readonly id: string;
    readonly name: string;
    readonly strategy: string;
  };
  readonly organization?: {
    readonly id: string;
    readonly name: string;
    readonly display_name: string;
    readonly metadata: Readonly<Record<string, string>>;
  };
  readonly request: ActionRequest;
  /** The Action's secrets: strings, by name. */
  readonly secrets: Readonly<Record<string, string>>;
  readonly tenant: ActionTenant;
  readonly user: {
    readonly user_id: string;
    readonly email?: string;
    readonly email_verified?: boolean;
    readonly name?: string;
    readonly app_metadata: Readonly<Record<string, unknown>>;
    readonly user_metadata: Readonly<Record<string, unknown>>;
  };
}

/**
 * The `api` of a `post-login` Action.
 * @see https://auth0.com/docs/customize/actions/explore-triggers/signup-and-login-triggers/login-trigger/post-login-api-object
 */
export interface PostLoginApi {
  readonly access: {
    /** Refuse the login with `reason`. */
    deny(reason: string): PostLoginApi;
  };
  readonly accessToken: {
    /** Set a claim on the access token. */
    setCustomClaim(name: string, value: unknown): PostLoginApi;
  };
  readonly idToken: {
    /** Set a claim on the ID token. */
    setCustomClaim(name: string, value: unknown): PostLoginApi;
  };
  readonly user: {
    /** Set a key of the user's `app_metadata`. */
    setAppMetadata(key: string, value: unknown): PostLoginApi;
    /** Set a key of the user's `user_metadata`. */
    setUserMetadata(key: string, value: unknown): PostLoginApi;
  };
}

/**
 * What an effectful Action's handlers may use: the Action's runtime
 * context and a `Scope` that closes when the call returns, beside the
 * HTTP client, secure random and the stack every program gets.
 */
export type ActionHandlerServices =
  | RuntimeContext
  | Scope.Scope
  | HttpClient.HttpClient
  | SecureRandom.SecureRandom
  | Stack
  | Stage;

/** A handler of an effectful Action: Auth0's `event` and `api` in, an Effect out. */
export type ActionHandler<Event = unknown, Api = unknown> = {
  // Method syntax checks parameters bivariantly, so a handler of a typed
  // trigger also fits the untyped index signature below.
  bivariance(event: Event, api: Api): Effect.Effect<unknown, unknown, ActionHandlerServices>;
}["bivariance"];

/** The handlers of the triggers whose `event` and `api` Alchemy types. */
export interface ActionHandlers {
  /** The `credentials-exchange` handler. */
  readonly onExecuteCredentialsExchange?: ActionHandler<
    CredentialsExchangeEvent,
    CredentialsExchangeApi
  >;
  /** The `post-login` handler. */
  readonly onExecutePostLogin?: ActionHandler<PostLoginEvent, PostLoginApi>;
}

/**
 * Handlers an effectful Action returns, named `onExecute` followed by its
 * trigger in PascalCase (`onExecuteCredentialsExchange`). Triggers other
 * than those of {@link ActionHandlers} take `unknown` `event` and `api`.
 */
export type ActionShape =
  | void
  | (ActionHandlers & {
      readonly [handler: `onExecute${string}`]: ActionHandler | undefined;
    });

/** The runtime context of an `Auth0.Action`. */
export type ActionRuntimeContext = BaseRuntimeContext;

/**
 * Runtime context of an Action. Values a program captures with `set` become
 * Action secrets; `get` reads them back from the secrets the bootstrap
 * provides (Auth0 hands them to each call as `event.secrets`, never as
 * environment variables). `serve` keeps the handlers the program returns,
 * and the bootstrap reads them back with `shape`.
 */
const makeActionRuntimeContext = (id: string): ActionRuntimeContext => {
  const env: Record<string, Output.Output> = {};
  let handlers: Record<string, unknown> = {};
  return {
    Type: "Auth0.Action",
    id,
    env,
    get: <T>(key: string) =>
      Effect.gen(function* () {
        const secrets = yield* ActionSecrets;
        return unpackEnvValue<T>(secrets[key]);
      }),
    set: (key, value) =>
      Effect.sync(() => {
        env[key] = value.pipe(Output.map(packEnvValueKeepRedacted));
        return key;
      }),
    serve: (_fetch, options) =>
      Effect.sync(() => {
        handlers = { ...options?.shape };
      }),
    shape: () => handlers,
  };
};

/**
 * An Auth0 Action: Node code Auth0 runs inside one of its flows (a login,
 * a Machine to Machine token exchange, a sign-up, a password change, …).
 * Alchemy bundles the handler file, uploads it, waits for Auth0 to build
 * it, deploys it, and binds it to its trigger.
 *
 * Auth0 Actions carry no metadata, so Alchemy recognizes the Actions it
 * created by their generated name (`${app}-${id}-${stage}-<suffix>`): an
 * Action with another name is never listed by `alchemy nuke`, and one
 * found at the name is adopted only with `--adopt`. Actions installed from
 * the Auth0 Marketplace are never changed or deleted.
 *
 * Binding to the trigger keeps every other Action bound there, in its
 * order, and appends this one last. Destroying the Action unbinds it, then
 * deletes it.
 *
 * @see https://auth0.com/docs/customize/actions
 *
 * ### Async Action
 * `main` points at an ordinary handler file with no Effect. Every `env`
 * entry becomes an Action secret, read as `event.secrets.KEY`, and
 * `Auth0.InferEnv` types it.
 *
 * **Example:** Add a claim to Machine to Machine tokens
 * ```typescript
 * // alchemy.run.ts
 * export const AddClaims = Auth0.Action("AddClaims", {
 *   main: "./src/add-claims.ts",
 *   trigger: "credentials-exchange",
 *   env: {
 *     GREETING: "hello",
 *     API_KEY: Config.Redacted("API_KEY"),
 *   },
 * });
 * export type AddClaimsEnv = Auth0.InferEnv<typeof AddClaims>;
 * ```
 *
 * ```typescript
 * // src/add-claims.ts
 * import type { AddClaimsEnv } from "../alchemy.run.ts";
 *
 * export const onExecuteCredentialsExchange = async (
 *   event: { secrets: AddClaimsEnv },
 *   api: { accessToken: { setCustomClaim(name: string, value: unknown): void } },
 * ) => {
 *   api.accessToken.setCustomClaim("https://example.com/greeting", event.secrets.GREETING);
 * };
 * ```
 *
 * **Example:** A login Action with an npm dependency
 * ```typescript
 * const Enrich = yield* Auth0.Action("Enrich", {
 *   main: "./src/enrich.ts",
 *   trigger: { id: "post-login", version: "v3" },
 *   dependencies: ["jose@5.9.6"],
 * });
 * ```
 *
 * **Example:** Deploy without binding to the trigger
 * ```typescript
 * const Draft = yield* Auth0.Action("Draft", {
 *   main: "./src/draft.ts",
 *   trigger: "post-login",
 *   bind: false,
 * });
 * ```
 *
 * ### Effectful Action
 * Declare the Action as a class whose `main` is its own file
 * (`import.meta.url`) and whose program returns the trigger's handler,
 * named `onExecute` followed by the trigger in PascalCase. The program runs
 * once per Action instance, on its first call, and is where bindings
 * resolve; the handler runs on every call with Auth0's `event` and `api`
 * and returns an Effect, in a `Scope` that closes when the call returns.
 * A failed handler fails the flow.
 *
 * Alchemy bundles the file with a bootstrap and has Auth0 install `effect`
 * at the version installed beside `main`, so the code stays under Auth0's
 * 100 KB. `env` entries and bound values become Action secrets, read with
 * `Config` (`Config.String("GREETING")`) or `event.secrets`. Auth0 has no
 * file system or child processes to offer: the program gets an HTTP client
 * and secure random, not Node's file system.
 *
 * Bindings that call the Management API bring Alchemy's runtime and
 * distilled's client, about 80 KB of the 100 KB together. Each operation
 * then adds its request and response schemas, from about 1 KB to 6 KB (an
 * operation that answers with a whole application, like
 * `RotateClientSecret`, adds the most), so one Action holds about 5 to 10
 * bindings. Spread more over several Actions on the same trigger. A bundle
 * that doesn't fit fails the deploy with `ActionCodeTooLarge`.
 *
 * **Example:** Add a claim to Machine to Machine tokens
 * ```typescript
 * // src/add-claims.ts
 * export default class AddClaims extends Auth0.Action<AddClaims>()(
 *   "AddClaims",
 *   {
 *     main: import.meta.url,
 *     trigger: "credentials-exchange",
 *     env: { GREETING: "hello" },
 *   },
 *   Effect.gen(function* () {
 *     return {
 *       onExecuteCredentialsExchange: (
 *         event: Auth0.CredentialsExchangeEvent,
 *         api: Auth0.CredentialsExchangeApi,
 *       ) =>
 *         Effect.gen(function* () {
 *           const greeting = yield* Config.String("GREETING");
 *           api.accessToken.setCustomClaim("https://example.com/greeting", greeting);
 *           api.accessToken.setCustomClaim("https://example.com/client", event.client.name);
 *         }),
 *     };
 *   }),
 * ) {}
 * ```
 *
 * ```typescript
 * // alchemy.run.ts
 * import AddClaims from "./src/add-claims.ts";
 *
 * const action = yield* AddClaims;
 * ```
 *
 * `Auth0.CredentialsExchangeEvent`/`CredentialsExchangeApi` and
 * `Auth0.PostLoginEvent`/`PostLoginApi` type the `credentials-exchange` and
 * `post-login` handlers; other triggers' handlers take `unknown`.
 *
 * ### Looking up an existing Action
 * `Action.lookup` references an Action Alchemy doesn't manage. It is read
 * during plan and deploy, never changed or deleted.
 *
 * **Example:** Reference an Action by its name
 * ```typescript
 * const existing = Auth0.Action.lookup({ name: "add-roles" });
 * ```
 *
 * @resource
 * @product Actions
 */
export const Action: Platform<Action, never, ActionShape, ActionRuntimeContext> & {
  /**
   * Async constructor: `main` is a plain handler file. Captures the `env`
   * literal so {@link InferEnv} types `event.secrets`.
   */
  <const Env extends Record<string, any>, PropsReq = never>(
    id: string,
    props:
      | InputProps<ActionProps<Env>>
      | Effect.Effect<InputProps<ActionProps<Env>>, never, PropsReq>,
  ): Effect.Effect<Action<Env>, never, Providers | PropsReq>;
  /**
   * Reference an Action this stack doesn't manage, by its ID or name. Read
   * during plan and deploy, never changed or deleted.
   */
  lookup(props: PropsInput<ActionLookup>): Action;
} = Platform("Auth0.Action", {
  createRuntimeContext: makeActionRuntimeContext,
});

/** The Action's code is larger than Auth0 accepts. */
export class ActionCodeTooLarge extends Data.TaggedError("Auth0.ActionCodeTooLarge")<{
  readonly bytes: number;
  readonly maxBytes: number;
}> {
  override get message() {
    return `The bundled Action code is ${this.bytes} bytes; Auth0 accepts at most ${this.maxBytes}. List large packages in \`dependencies\` so Auth0 installs them instead of bundling them, or spread the Action's bindings over several Actions.`;
  }
}

/** The bundler produced no code for the Action. */
export class ActionBundleFailed extends Data.TaggedError("Auth0.ActionBundleFailed")<{
  readonly message: string;
}> {}

/** The trigger is not one the tenant offers. */
export class ActionTriggerUnknown extends Data.TaggedError("Auth0.ActionTriggerUnknown")<{
  readonly message: string;
}> {}

/** Auth0 failed to build the Action (e.g. a dependency could not be installed). */
export class ActionBuildFailed extends Data.TaggedError("Auth0.ActionBuildFailed")<{
  readonly message: string;
}> {}

/** Auth0 did not finish building or deploying the Action in time. */
export class ActionNotReady extends Data.TaggedError("Auth0.ActionNotReady")<{
  readonly message: string;
}> {}

/**
 * Auth0 accepts at most 100 KB of code, counted in thousands: `POST` answers
 * 400 "Code is required and must not exceed 100KB." for 101,129 bytes
 * (observed 2026-12-11).
 */
const MAX_CODE_BYTES = 100_000;
/** `GET /actions/actions?actionName=` answers 400 for a name over 63 characters. */
const MAX_NAME_LENGTH = 63;
const ACTIONS_PAGE_SIZE = 50;
const BINDINGS_PAGE_SIZE = 50;

type ObservedAction =
  | auth0.GetActionResponseContent
  | auth0.CreateActionResponseContent
  | auth0.UpdateActionResponseContent
  | auth0.Action;

const triggerOf = (trigger: ActionProps["trigger"]): ActionTriggerRef =>
  typeof trigger === "string" ? { id: trigger } : trigger;

/** `name@version` → `{ name, version }`, `@scope/pkg@1` included. */
const parseDependency = (spec: string): { name: string; version: string } => {
  const at = spec.lastIndexOf("@");
  return at > 0
    ? { name: spec.slice(0, at), version: spec.slice(at + 1) || "latest" }
    : { name: spec, version: "latest" };
};

const dependencyKey = (dependency: { name?: string; version?: string }) =>
  `${dependency.name ?? ""}@${dependency.version ?? ""}`;

const sameDependencies = (
  observed: ReadonlyArray<{ name?: string; version?: string }> | undefined,
  desired: ReadonlyArray<{ name: string; version: string }>,
): boolean => {
  const have = (observed ?? []).map(dependencyKey).sort();
  const want = desired.map(dependencyKey).sort();
  return have.length === want.length && have.every((key, i) => key === want[i]);
};

const moduleKey = (module: { module_id?: string; module_version_id?: string }) =>
  `${module.module_id ?? ""}@${module.module_version_id ?? ""}`;

/**
 * The modules the Action must import, or `undefined` when the props leave
 * them alone. Modules an earlier deploy set and the props no longer do are
 * removed.
 */
const desiredModules = (
  news: ActionProps,
  olds: ActionProps | undefined,
): auth0.ActionModuleReference[] | undefined =>
  news.modules !== undefined
    ? news.modules.map((module) => ({
        module_id: module.moduleId,
        module_version_id: module.moduleVersionId,
      }))
    : olds?.modules !== undefined
      ? []
      : undefined;

const sameModules = (
  observed: ReadonlyArray<auth0.ActionModuleReference> | undefined,
  desired: ReadonlyArray<auth0.ActionModuleReference>,
): boolean => {
  const have = (observed ?? []).map(moduleKey).sort();
  const want = desired.map(moduleKey).sort();
  return have.length === want.length && have.every((key, i) => key === want[i]);
};

const toAttrs = (
  action: ObservedAction,
  codeHash: string,
  secretsHash: string | undefined,
): ActionAttributes => {
  const trigger = action.supported_triggers?.[0];
  return {
    actionId: action.id!,
    name: action.name ?? "",
    trigger: { id: trigger?.id ?? "", version: trigger?.version },
    deployedVersionId: action.deployed_version?.id,
    deployedVersionNumber: action.deployed_version?.number,
    status: action.status,
    runtime: action.runtime,
    codeHash,
    secretsHash,
  };
};

/** The attributes of an observed Action, hashing the code Auth0 holds. */
const observedAttrs = Effect.fn(function* (
  action: ObservedAction,
  secretsHash: string | undefined,
) {
  return toAttrs(action, yield* sha256(action.code ?? ""), secretsHash);
});

/** Get an Action by its ID; `undefined` when missing. */
const getAction = (actionId: string) =>
  auth0.getAction({ id: actionId }).pipe(Effect.catchTag("ActionNotFound", () => Effect.undefined));

const listActions = (filter: Pick<auth0.GetActionsRequest, "actionName" | "installed">) =>
  auth0.getActions.items({ ...filter, per_page: ACTIONS_PAGE_SIZE }).pipe(
    Stream.runCollect,
    Effect.map((actions) => Array.from(actions) as auth0.Action[]),
  );

/** The tenant Action with exactly this name. */
const findByName = Effect.fn(function* (name: string) {
  const actions = yield* listActions({ actionName: name });
  return actions.find((action) => action.id !== undefined && action.name === name);
});

/** By the ID in state, else by the name this resource claims. */
const observe = Effect.fn(function* (actionId: string | undefined, name: string) {
  if (actionId !== undefined) {
    const byId = yield* getAction(actionId);
    if (byId !== undefined) return { action: byId as ObservedAction, byId: true };
  }
  const byName = yield* findByName(name);
  return byName === undefined ? undefined : { action: byName as ObservedAction, byId: false };
});

/** The identity this resource claims: its name. */
const identityOf = Effect.fn(function* (id: string, props: ActionProps | undefined) {
  const physicalName = yield* createPhysicalName({ id, maxLength: MAX_NAME_LENGTH });
  // Props of an interrupted create can hold holes where unresolved
  // references were stripped: only a string is an explicit value.
  return {
    physicalName,
    name: typeof props?.name === "string" ? props.name : physicalName,
  };
});

/** Marketplace Actions belong to their integration, never to a stack. */
const refuseInstalled = (action: ObservedAction) =>
  action.installed_integration_id
    ? Effect.fail(
        new ProtectedAuth0Object({
          message: `Refusing to change Auth0 Action ${action.id} (${action.name}): it is installed from the Marketplace.`,
        }),
      )
    : Effect.void;

/** The tenant's current version of a trigger, its default runtime and binding policy. */
const resolveTrigger = Effect.fn(function* (ref: ActionTriggerRef) {
  const { triggers } = yield* auth0.getTriggers({});
  const versions = (triggers ?? []).filter((trigger) => trigger.id === ref.id);
  const current =
    (ref.version !== undefined
      ? versions.find((trigger) => trigger.version === ref.version)
      : undefined) ??
    versions.find((trigger) => trigger.status === "CURRENT") ??
    versions.at(-1);
  if (current === undefined) {
    return yield* new ActionTriggerUnknown({
      message: `Auth0 offers no Actions trigger "${ref.id}"${ref.version ? ` version ${ref.version}` : ""}.`,
    });
  }
  return {
    id: ref.id,
    version: ref.version ?? current.version,
    defaultRuntime: current.default_runtime,
    triggerBound: current.binding_policy !== "entity-bound",
  };
});

/** `credentials-exchange` → `onExecuteCredentialsExchange`: the handler Auth0 calls. */
const actionHandlerName = (triggerId: string): string =>
  `onExecute${triggerId
    .split(/[^a-zA-Z0-9]+/)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join("")}`;

/**
 * Packages the bootstrap of an effectful Action loads at runtime and Auth0
 * installs. Auth0's Node 22 runtime loads them with `require`, which loads
 * an ES module package such as Effect.
 */
const EFFECTFUL_RUNTIME_PACKAGES = ["effect"] as const;

/** distilled's packages, installed by Auth0 when they resolve beside `main`. */
const DISTILLED_RUNTIME_PACKAGES = ["@distilled.cloud/core", "@distilled.cloud/auth0"] as const;

/** The version of `name` installed where Node resolves it from `fromDir`. */
const installedVersion = Effect.fn(function* (fromDir: string, name: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  let dir = fromDir;
  while (true) {
    const manifest = path.join(dir, "node_modules", name, "package.json");
    if (yield* fs.exists(manifest)) {
      const text = yield* fs.readFileString(manifest);
      const version = yield* Effect.try({
        try: () => (JSON.parse(text) as { version?: unknown }).version,
        catch: () =>
          new ActionBundleFailed({
            message: `Could not read the version of "${name}" (${manifest}).`,
          }),
      });
      return typeof version === "string" ? version : undefined;
    }
    const parent = path.dirname(dir);
    if (parent === dir) return undefined;
    dir = parent;
  }
});

/**
 * The entry of an effectful Action: the bootstrap builds the program `main`
 * declares and exports the trigger's handler, which Auth0 calls.
 */
const effectfulEntry = (handlerName: string) => (importPath: string) =>
  `
import { bootstrap } from "@alchemy.run/auth0/Bootstrap";
import entrypoint from ${JSON.stringify(importPath)};

export const ${handlerName} = bootstrap(entrypoint, ${JSON.stringify(handlerName)});
`;

/**
 * Bundles `main` into one CommonJS file: the Action's code. An async
 * Action's `main` is bundled as it is; an effectful one is wrapped in the
 * bootstrap entry, Effect included.
 */
const bundleAction = Effect.fn(function* (props: ActionProps) {
  const realMain = yield* TempRoot.resolveMainPath(props.main);
  const cwd = yield* TempRoot.findCwdForBundle(realMain);
  const effectful = props.isExternal !== true;
  // Auth0 installs the declared dependencies: keep their imports. An
  // effectful Action also has Auth0 install Effect, at the version `main`
  // resolves, rather than bundle it (Effect alone is over 100 KB).
  const declared = (props.dependencies ?? []).map(parseDependency);
  const runtimeDependencies = effectful
    ? yield* Effect.forEach(
        EFFECTFUL_RUNTIME_PACKAGES.filter((name) => !declared.some((dep) => dep.name === name)),
        (name) =>
          installedVersion(cwd, name).pipe(
            Effect.flatMap((version) =>
              version === undefined
                ? Effect.fail(
                    new ActionBundleFailed({
                      message: `An effectful Action needs "${name}" installed beside ${props.main}; it was not found.`,
                    }),
                  )
                : Effect.succeed({ name, version }),
            ),
          ),
      )
    : [];
  // distilled's protocol is most of an Action that calls the Management
  // API: have Auth0 install it too where it resolves beside `main`.
  const sdkDependencies = effectful
    ? (yield* Effect.forEach(
        DISTILLED_RUNTIME_PACKAGES.filter((name) => !declared.some((dep) => dep.name === name)),
        (name) =>
          installedVersion(cwd, name).pipe(
            Effect.map((version) => (version === undefined ? [] : [{ name, version }])),
          ),
      )).flat()
    : [];
  const dependencies = [...declared, ...runtimeDependencies, ...sdkDependencies];
  const installed = new Set(dependencies.map((dependency) => dependency.name));
  const configuredExternal = props.bundle?.input?.external;
  const entryPlugin = effectful
    ? (yield* Bundle.virtualEntryPlugin)(
        effectfulEntry(actionHandlerName(triggerOf(props.trigger).id)),
      )
    : undefined;
  const build = (keepNames: boolean) =>
    Bundle.build(
      {
        ...props.bundle?.input,
        input: realMain,
        cwd,
        platform: "node",
        external: (moduleId, parentId, isResolved) => {
          const root = parsePackageRootFromSpecifier(moduleId);
          if (root !== undefined && installed.has(root)) return true;
          if (typeof configuredExternal === "function") {
            return configuredExternal(moduleId, parentId, isResolved) === true;
          }
          if (configuredExternal === undefined) return false;
          const matchers = Array.isArray(configuredExternal)
            ? configuredExternal
            : [configuredExternal];
          return matchers.some((matcher) =>
            typeof matcher === "string" ? matcher === moduleId : matcher.test(moduleId),
          );
        },
        resolve: {
          ...props.bundle?.input?.resolve,
          conditionNames: [...Bundle.NODE_CONDITION_NAMES],
        },
        plugins: [props.bundle?.input?.plugins, entryPlugin],
      },
      {
        // An effectful Action carries Effect and the bootstrap: minify it to
        // stay under Auth0's 100 KB, keeping names for Effect's spans.
        ...(effectful ? { minify: true, keepNames } : {}),
        ...props.bundle?.output,
        // Auth0 loads the code as a CommonJS module and calls the trigger's
        // `exports.onExecute<Trigger>`.
        format: "cjs",
        entryFileNames: "index.js",
        codeSplitting: false,
      },
      props.bundle,
    ).pipe(
      Effect.map((output) => {
        const file =
          output.files.find((candidate) => candidate.path === "index.js") ?? output.files[0];
        const code =
          typeof file.content === "string" ? file.content : new TextDecoder().decode(file.content);
        return { code, bytes: new TextEncoder().encode(code).byteLength };
      }),
    );
  let { code, bytes } = yield* build(true);
  // Kept names cost about 12 KB. An Action whose bindings call the
  // Management API also carries distilled's protocol (about 55 KB), so when
  // the names push the code over Auth0's limit they are dropped, unless the
  // bundle options set `keepNames` themselves.
  if (effectful && bytes > MAX_CODE_BYTES && props.bundle?.output?.keepNames === undefined) {
    ({ code, bytes } = yield* build(false));
  }
  if (code.trim().length === 0) {
    return yield* new ActionBundleFailed({ message: `Bundling ${props.main} produced no code.` });
  }
  if (bytes > MAX_CODE_BYTES) {
    return yield* new ActionCodeTooLarge({ bytes, maxBytes: MAX_CODE_BYTES });
  }
  return { code, hash: yield* sha256(code), dependencies, effectful };
});

/** A secret value as Auth0 takes it: a string, kept `Redacted` when it was. */
const secretValue = (value: unknown): string | Redacted.Redacted<string> | undefined => {
  if (Redacted.isRedacted(value)) {
    const text = value.pipe(Redacted.value, envString);
    return text === undefined ? undefined : Redacted.make(text);
  }
  return envString(value);
};

/** The Action's secrets: what bindings attach, then the `env` prop. */
const desiredSecrets = (
  env: Record<string, unknown> | undefined,
  bindings: ReadonlyArray<ResourceBinding<ActionBinding>>,
) => {
  const merged: Record<string, unknown> = {
    ...bindings
      .filter(
        (binding: ResourceBinding<ActionBinding> & { action?: string }) =>
          binding.action !== "delete",
      )
      .reduce<Record<string, unknown>>((all, binding) => ({ ...all, ...binding.data?.env }), {}),
    ...env,
  };
  return Object.entries(merged)
    .flatMap(([name, value]) => {
      const secret = secretValue(value);
      return secret === undefined ? [] : [{ name, value: toRedacted(secret) }];
    })
    .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
};

/** A hash of the secrets' names and values, salted with the Action's name. */
const hashSecrets = (
  name: string,
  secrets: ReadonlyArray<{ name: string; value: string | Redacted.Redacted<string> }>,
) =>
  sha256(
    JSON.stringify([
      "alchemy:auth0-action-secrets",
      name,
      secrets.map((secret) => [secret.name, reveal(secret.value)]),
    ]),
  );

const sameSecretNames = (
  observed: ReadonlyArray<{ name?: string }> | undefined,
  desired: ReadonlyArray<{ name: string }>,
): boolean => {
  const have = (observed ?? []).map((secret) => secret.name ?? "").sort();
  const want = desired.map((secret) => secret.name);
  return have.length === want.length && have.every((name, i) => name === want[i]);
};

// Building and deploying usually take a second or two (a few more with
// dependencies to install): poll every 2 seconds, for at most a minute.
const pollSchedule = Schedule.spaced("2 seconds");
const POLL_TIMES = 30;

/** Wait until the Action's draft is built, so it can be deployed. */
const waitBuilt = Effect.fn(function* (actionId: string) {
  const action = yield* auth0.getAction({ id: actionId }).pipe(
    Effect.repeat({
      schedule: pollSchedule,
      until: (observed) => observed.status === "built" || observed.status === "failed",
      times: POLL_TIMES,
    }),
  );
  if (action.status === "failed") {
    return yield* new ActionBuildFailed({
      message: `Auth0 failed to build Action ${action.name} (${actionId}); check its code and dependencies in the Auth0 dashboard.`,
    });
  }
  if (action.status !== "built") {
    return yield* new ActionNotReady({
      message: `Auth0 Action ${action.name} (${actionId}) is still ${action.status} after a minute.`,
    });
  }
  return action;
});

/** Deploy the built draft and wait until its version is the deployed one. */
const deploy = Effect.fn(function* (actionId: string) {
  yield* auth0.postDeployAction({ id: actionId });
  const action = yield* auth0.getAction({ id: actionId }).pipe(
    Effect.repeat({
      schedule: pollSchedule,
      until: (observed) =>
        observed.all_changes_deployed === true && observed.deployed_version?.deployed === true,
      times: POLL_TIMES,
    }),
  );
  if (action.all_changes_deployed !== true || action.deployed_version?.deployed !== true) {
    return yield* new ActionNotReady({
      message: `Auth0 did not deploy Action ${action.name} (${actionId}) within a minute.`,
    });
  }
  return action;
});

const listBindings = (triggerId: string) =>
  auth0.getBindings.items({ triggerId, per_page: BINDINGS_PAGE_SIZE }).pipe(
    Stream.runCollect,
    Effect.map((bindings) => Array.from(bindings) as auth0.ActionBinding[]),
  );

/**
 * Make the Action bound (once, appended last) or unbound on its trigger.
 * `patchBindings` replaces the trigger's whole ordered list, so the other
 * bindings are sent back by their binding ID, which keeps them, their
 * display names and their order exactly as they are.
 */
const syncBinding = Effect.fn(function* (input: {
  triggerId: string;
  actionId: string;
  name: string;
  bound: boolean;
}) {
  const bindings = yield* listBindings(input.triggerId);
  const own = bindings.filter((binding) => binding.action?.id === input.actionId);
  const others = bindings.filter(
    (binding) => binding.id !== undefined && binding.action?.id !== input.actionId,
  );
  const keep = others.map((binding) => ({ ref: { type: "binding_id", value: binding.id! } }));
  if (input.bound) {
    if (own.length === 1) return;
    if (own.length > 1) {
      // Bound twice: keep the first binding, in its place.
      const first = own[0]!.id;
      yield* auth0.patchBindings({
        triggerId: input.triggerId,
        bindings: bindings
          .filter((binding) => binding.action?.id !== input.actionId || binding.id === first)
          .map((binding) => ({ ref: { type: "binding_id", value: binding.id! } })),
      });
      return;
    }
    yield* auth0.patchBindings({
      triggerId: input.triggerId,
      bindings: [
        ...keep,
        { ref: { type: "action_id", value: input.actionId }, display_name: input.name },
      ],
    });
    return;
  }
  if (own.length > 0) {
    yield* auth0.patchBindings({ triggerId: input.triggerId, bindings: keep });
  }
});

export const ActionProvider = () =>
  Provider.effect(
    Action,
    Effect.gen(function* () {
      // A trigger's bindings are written as one whole list, so two Actions
      // binding at once would drop each other's write. Binding changes from
      // this process run one at a time (they are a read and one write).
      const bindingLock = yield* Semaphore.make(1);
      const withBindingLock = bindingLock.withPermits(1);
      // The bootstrap of an effectful Action builds its program's `Stack`
      // from these secrets.
      const stack = yield* Stack;
      const alchemySecrets = {
        ALCHEMY_STACK_NAME: stack.name,
        ALCHEMY_STAGE: stack.stage,
      };

      return Action.Provider.of({
        stables: ["actionId"],
        // Actions go before the modules they import.
        nuke: { dependsOn: ["Auth0.ActionModule"] },

        diff: Effect.fn(function* ({ news: desired, output }) {
          // Handlers of an effectful Action are covered by the code hash.
          const news = stripEffects(desired);
          if (news === undefined || !isResolved(news) || output === undefined) return undefined;
          if (triggerOf(news.trigger).id !== output.trigger.id) {
            // Reconcile finds an Action by its name, so under the same name the
            // replacement would take the old one: delete it first.
            return { action: "replace", deleteFirst: news.name === output.name } as const;
          }
          const bundled = yield* bundleAction(news);
          if (bundled.hash !== output.codeHash) return { action: "update" } as const;
          return undefined;
        }),

        lookup: Effect.fn(function* (props) {
          const action =
            "actionId" in props ? yield* getAction(props.actionId) : yield* findByName(props.name);
          if (action === undefined || action.id === undefined) return undefined;
          return yield* observedAttrs(action, undefined);
        }),

        read: Effect.fn(function* ({ id, olds, output, previous }) {
          const { physicalName, name } = yield* identityOf(id, olds);
          const found = yield* observe(output?.actionId, output?.name ?? name);
          if (found === undefined) return undefined;
          const attrs = yield* observedAttrs(found.action, output?.secretsHash);
          if (found.action.installed_integration_id) return Unowned(attrs);
          // No metadata to mark ownership: the ID in state, the previous
          // generation's ID, or the generated name proves the Action is ours.
          const owned =
            found.byId ||
            (previous !== undefined && previous.actionId === found.action.id) ||
            found.action.name === physicalName;
          return owned ? attrs : Unowned(attrs);
        }),

        list: Effect.fn(function* () {
          const actions = yield* listActions({ installed: false });
          const owned = actions.filter(
            (action) =>
              action.id !== undefined &&
              !action.installed_integration_id &&
              hasPhysicalNameShape(action.name, MAX_NAME_LENGTH),
          );
          return yield* Effect.forEach(owned, (action) => observedAttrs(action, undefined));
        }),

        reconcile: Effect.fn(function* ({ id, news, olds, output, bindings }) {
          const { name } = yield* identityOf(id, news);
          const modules = desiredModules(news, olds);
          const trigger = yield* resolveTrigger(triggerOf(news.trigger));
          const bundled = yield* bundleAction(news);
          const runtime = news.runtime ?? trigger.defaultRuntime ?? "node22";
          const dependencies = bundled.dependencies;
          const secrets = desiredSecrets(
            bundled.effectful ? { ...news.env, ...alchemySecrets } : news.env,
            (bindings ?? []) as ReadonlyArray<ResourceBinding<ActionBinding>>,
          );
          const secretsHash = yield* hashSecrets(name, secrets);
          const supportedTriggers = [{ id: trigger.id, version: trigger.version }];

          // Observe: by the ID in state, else by the name.
          let action: ObservedAction | undefined = (yield* observe(output?.actionId, name))?.action;
          let fresh = false;

          // Ensure: create with everything. Names are unique in the tenant:
          // a concurrent create answers 409, observe the winner.
          if (action === undefined) {
            const created = yield* auth0
              .postAction({
                name,
                supported_triggers: supportedTriggers,
                code: bundled.code,
                runtime,
                dependencies,
                secrets,
                ...(modules !== undefined && modules.length > 0 ? { modules } : {}),
              })
              .pipe(
                Effect.map((made) => ({ action: made as ObservedAction, fresh: true })),
                Effect.catchTag("ActionNameTaken", (conflict) =>
                  findByName(name).pipe(
                    Effect.flatMap((found) =>
                      found === undefined
                        ? Effect.fail(conflict)
                        : Effect.succeed({ action: found as ObservedAction, fresh: false }),
                    ),
                  ),
                ),
              );
            action = created.action;
            fresh = created.fresh;
          }
          yield* refuseInstalled(action);
          const actionId = action.id!;

          // Sync: PATCH only what differs from what Auth0 holds. Secret
          // values are never returned: they are re-sent when their names
          // differ or the hash of what was last sent differs.
          if (!fresh) {
            const observedTrigger = action.supported_triggers?.[0];
            const delta: Omit<auth0.PatchActionRequest, "id"> = {
              ...(action.name !== name ? { name } : {}),
              ...(action.code !== bundled.code ? { code: bundled.code } : {}),
              ...(action.runtime !== runtime ? { runtime } : {}),
              ...(sameDependencies(action.dependencies, dependencies) ? {} : { dependencies }),
              ...(observedTrigger?.id === trigger.id && observedTrigger.version === trigger.version
                ? {}
                : { supported_triggers: supportedTriggers }),
              ...(sameSecretNames(action.secrets, secrets) && output?.secretsHash === secretsHash
                ? {}
                : { secrets }),
              ...(modules === undefined || sameModules(action.modules, modules) ? {} : { modules }),
            };
            if (Object.keys(delta).length > 0) {
              action = yield* auth0.patchAction({ id: actionId, ...delta });
            }
          }

          // Deploy whenever the draft holds changes the deployed version
          // doesn't (a fresh Action has no deployed version yet).
          if (action.all_changes_deployed !== true || action.deployed_version === undefined) {
            yield* waitBuilt(actionId);
            action = yield* deploy(actionId);
          }

          // Bind to (or unbind from) the trigger.
          yield* withBindingLock(
            syncBinding({
              triggerId: trigger.id,
              actionId,
              name,
              bound: (news.bind ?? true) && trigger.triggerBound,
            }),
          );

          return toAttrs(action, bundled.hash, secretsHash);
        }),

        delete: Effect.fn(function* ({ output }) {
          const action = yield* getAction(output.actionId);
          if (action === undefined) return;
          yield* refuseInstalled(action);
          // Auth0 refuses to delete a bound Action (409): unbind it first,
          // leaving every other binding of the trigger as it is.
          const triggerId = action.supported_triggers?.[0]?.id ?? output.trigger.id;
          // Entity-bound triggers (`custom-token-exchange`, `event-stream`)
          // take no bindings, and Auth0 answers 400 "Invalid Argument" to a
          // forced delete of their Actions (observed 2026-12-11).
          const triggerBound = yield* resolveTrigger({ id: triggerId }).pipe(
            Effect.map((trigger) => trigger.triggerBound),
            Effect.catchTag("Auth0.ActionTriggerUnknown", () => Effect.succeed(true)),
          );
          if (triggerBound) {
            yield* withBindingLock(
              syncBinding({
                triggerId,
                actionId: output.actionId,
                name: output.name,
                bound: false,
              }),
            );
          }
          // `force` detaches a binding written after the unbind above.
          yield* auth0
            .deleteAction({ id: output.actionId, ...(triggerBound ? { force: true } : {}) })
            .pipe(Effect.catchTag("ActionNotFound", () => Effect.void));
        }),
      });
    }),
  );

import * as modules from "@distilled.cloud/auth0/unstable/auth0";
import { Unowned } from "alchemy/AdoptPolicy";
import { isResolved } from "alchemy/Diff";
import { createPhysicalName } from "alchemy/PhysicalName";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import { reveal, toRedacted } from "alchemy/Util/Redaction";
import { sha256 } from "alchemy/Util/sha256";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
import * as Schedule from "effect/Schedule";
import * as Stream from "effect/Stream";
import { hasPhysicalNameShape } from "./Ownership.ts";
import type { Providers } from "./Providers.ts";

export interface ActionModuleProps {
  /**
   * Name of the module, unique in the tenant. Actions import the module by
   * this name. Auth0 cannot rename a module, so changing it replaces the
   * module. Alchemy recognizes the modules it created by their generated
   * name, so a module with a custom name is never listed by `alchemy nuke`.
   * At most 64 characters of `a-z`, `0-9`, `-` and `_`, starting with a
   * letter or digit.
   * @default `${app}-${id}-${stage}-<suffix>`, lowercased
   */
  name?: string;
  /**
   * Source code of the module (CommonJS), at most 64 KiB. A change updates
   * the module and publishes a new version.
   */
  code: string;
  /**
   * npm packages Auth0 installs for the module, as `name@version`
   * (`"lodash@4.17.21"`, `"@scope/pkg@1.0.0"`). A package without a version
   * is installed at `latest`.
   */
  dependencies?: string[];
  /**
   * Secrets of the module, by name. Values are strings or `Redacted`
   * strings. Auth0 never returns a secret's value, so Alchemy detects a
   * change against a hash of what it last sent.
   */
  secrets?: Record<string, string | Redacted.Redacted<string>>;
  /**
   * API version of the module. Auth0 sets it only when the module is
   * created, so changing it replaces the module.
   * @default Auth0's current module API version
   */
  apiVersion?: string;
}

export interface ActionModuleAttributes {
  /** ID of the module. */
  moduleId: string;
  /** Name of the module. */
  name: string;
  /**
   * ID of the latest published version. Pass it to an {@link Action}'s
   * `modules` so the Action runs this version.
   */
  latestVersionId: string;
  /** Number of the latest published version (1, 2, …). */
  publishedVersionNumber: number | undefined;
  /** npm packages of the module, as `name@version`, sorted. */
  dependencies: string[];
  /** The API version the props set, or `undefined` for Auth0's default. */
  apiVersion: string | undefined;
  /** SHA-256 of the module's code. */
  codeHash: string;
  /**
   * SHA-256 of the secrets' names and values Alchemy last sent, salted with
   * the module's name. Auth0 never returns secret values, so a change is
   * detected against this hash.
   */
  secretsHash: string | undefined;
}

/** Props for {@link ActionModule.lookup}: find a module this stack doesn't manage. */
export type ActionModuleLookup =
  | {
      /** The module's ID. */
      moduleId: string;
    }
  | {
      /** The module's name (exact match). */
      name: string;
    };

export type ActionModule = Resource<
  "Auth0.ActionModule",
  ActionModuleProps,
  ActionModuleAttributes,
  never,
  Providers,
  ActionModuleLookup
>;

/**
 * An Auth0 Actions module (Early Access): code, npm dependencies and
 * secrets shared by several {@link Action}s. Each change Alchemy makes is
 * published as a new module version; an Action runs the version it names
 * in its `modules`.
 *
 * Auth0 modules carry no metadata, so Alchemy recognizes the modules it
 * created by their generated name (`${app}-${id}-${stage}-<suffix>`): a
 * module with another name is never listed by `alchemy nuke`, and one found
 * at the name is adopted only with `--adopt`. Auth0 refuses to delete a
 * module that a deployed Action version still imports, so Actions are
 * deleted before their modules.
 *
 * Action modules are in Early Access: the tenant must have the feature
 * enabled.
 *
 * @see https://auth0.com/docs/customize/actions/action-modules
 *
 * ### Creating a module
 * **Example:** A module with a helper function
 * ```typescript
 * const helpers = yield* Auth0.ActionModule("Helpers", {
 *   code: "exports.greet = (name) => `hello ${name}`;",
 * });
 * ```
 *
 * **Example:** A module with npm dependencies and a secret
 * ```typescript
 * const billing = yield* Auth0.ActionModule("Billing", {
 *   code: billingCode,
 *   dependencies: ["stripe@17.0.0"],
 *   secrets: { STRIPE_KEY: Redacted.make(stripeKey) },
 * });
 * ```
 *
 * ### Using a module from an Action
 * **Example:** Run the module's latest published version
 * ```typescript
 * const helpers = yield* Auth0.ActionModule("Helpers", {
 *   code: "exports.greet = (name) => `hello ${name}`;",
 * });
 * const action = yield* Auth0.Action("Greet", {
 *   main: "./src/greet.ts",
 *   trigger: "post-login",
 *   modules: [{ moduleId: helpers.moduleId, moduleVersionId: helpers.latestVersionId }],
 * });
 * ```
 *
 * ### Looking up an existing module
 * `ActionModule.lookup` references a module Alchemy doesn't manage. It is
 * read during plan and deploy, never changed or deleted.
 *
 * **Example:** Reference a module by its name
 * ```typescript
 * const shared = Auth0.ActionModule.lookup({ name: "shared-helpers" });
 * ```
 *
 * @resource
 * @product Actions
 */
export const ActionModule = Resource<ActionModule>("Auth0.ActionModule");

type ObservedModule =
  | modules.GetActionModuleResponseContent
  | modules.CreateActionModuleResponseContent
  | modules.UpdateActionModuleResponseContent
  | modules.ActionModuleListItem;

/**
 * `POST /actions/modules` answers 400 for a name over 64 characters or one
 * that does not match `^[a-z0-9][a-z0-9_-]*$` (observed 2026-12-11).
 */
const MAX_NAME_LENGTH = 64;
const PAGE_SIZE = 50;

/** `name@version` → `{ name, version }`, `@scope/pkg@1` included. */
const parseDependency = (spec: string): { name: string; version: string } => {
  const at = spec.lastIndexOf("@");
  return at > 0
    ? { name: spec.slice(0, at), version: spec.slice(at + 1) || "latest" }
    : { name: spec, version: "latest" };
};

const dependencyKey = (dependency: { name?: string; version?: string }) =>
  `${dependency.name ?? ""}@${dependency.version ?? ""}`;

const sortedDependencies = (
  dependencies: ReadonlyArray<{ name?: string; version?: string }> | undefined,
): string[] => (dependencies ?? []).map(dependencyKey).sort();

const sameDependencies = (
  observed: ReadonlyArray<{ name?: string; version?: string }> | undefined,
  desired: ReadonlyArray<{ name: string; version: string }>,
): boolean => {
  const have = sortedDependencies(observed);
  const want = sortedDependencies(desired);
  return have.length === want.length && have.every((key, i) => key === want[i]);
};

/** The module's secrets as Auth0 takes them, sorted by name. */
const desiredSecrets = (secrets: ActionModuleProps["secrets"]) =>
  Object.entries(secrets ?? {})
    .map(([name, value]) => ({ name, value: toRedacted(value) }))
    .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));

/** A hash of the secrets' names and values, salted with the module's name. */
const hashSecrets = (
  name: string,
  secrets: ReadonlyArray<{ name: string; value: string | Redacted.Redacted<string> }>,
) =>
  sha256(
    JSON.stringify([
      "alchemy:auth0-action-module-secrets",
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

const toAttrs = Effect.fn(function* (
  module: ObservedModule,
  extra: { apiVersion: string | undefined; secretsHash: string | undefined },
) {
  const latest = "latest_version" in module ? module.latest_version : undefined;
  return {
    moduleId: module.id!,
    name: module.name ?? "",
    latestVersionId: latest?.id ?? "",
    // `GET /actions/modules/{id}` returns the number in `latest_version`
    // only; the list returns `latest_version_number` only.
    publishedVersionNumber: latest?.version_number ?? module.latest_version_number,
    dependencies: sortedDependencies(module.dependencies),
    apiVersion: extra.apiVersion,
    codeHash: yield* sha256(module.code ?? ""),
    secretsHash: extra.secretsHash,
  } satisfies ActionModuleAttributes;
});

/** Get a module by its ID; `undefined` when missing. */
const getModule = (moduleId: string) =>
  modules
    .getActionModule({ id: moduleId })
    .pipe(Effect.catchTag("ActionModuleNotFound", () => Effect.undefined));

const listModules = () =>
  modules.getActionModules.items({ per_page: PAGE_SIZE }).pipe(
    Stream.runCollect,
    Effect.map((items) => Array.from(items) as modules.ActionModuleListItem[]),
  );

/** The tenant module with exactly this name, read in full. */
const findByName = Effect.fn(function* (name: string) {
  const found = (yield* listModules()).find(
    (module) => module.id !== undefined && module.name === name,
  );
  return found === undefined ? undefined : yield* getModule(found.id!);
});

/** By the ID in state, else by the name this resource claims. */
const observe = Effect.fn(function* (moduleId: string | undefined, name: string) {
  if (moduleId !== undefined) {
    const byId = yield* getModule(moduleId);
    if (byId !== undefined) return { module: byId as ObservedModule, byId: true };
  }
  const byName = yield* findByName(name);
  return byName === undefined ? undefined : { module: byName as ObservedModule, byId: false };
});

/** The identity this resource claims: its name. */
const identityOf = Effect.fn(function* (id: string, props: ActionModuleProps | undefined) {
  const physicalName = yield* createPhysicalName({
    id,
    maxLength: MAX_NAME_LENGTH,
    lowercase: true,
  });
  // Props of an interrupted create can hold holes where unresolved
  // references were stripped: only a string is an explicit value.
  return {
    physicalName,
    name: typeof props?.name === "string" ? props.name : physicalName,
  };
});

export const ActionModuleProvider = () =>
  Provider.succeed(ActionModule, {
    stables: ["moduleId"],

    diff: Effect.fn(function* ({ id, news, output }) {
      if (!isResolved(news) || output === undefined) return undefined;
      // Auth0 has no rename and sets the API version on create only.
      const { name } = yield* identityOf(id, news);
      if (name !== output.name) return { action: "replace" } as const;
      if (news.apiVersion !== output.apiVersion) {
        // Reconcile finds a module by its name, so under the same name the
        // replacement would take the old one: delete it first.
        return { action: "replace", deleteFirst: news.name === output.name } as const;
      }
      return undefined;
    }),

    lookup: Effect.fn(function* (props) {
      const module =
        "moduleId" in props ? yield* getModule(props.moduleId) : yield* findByName(props.name);
      if (module === undefined || module.id === undefined) return undefined;
      return yield* toAttrs(module, { apiVersion: undefined, secretsHash: undefined });
    }),

    read: Effect.fn(function* ({ id, olds, output, previous }) {
      const { physicalName, name } = yield* identityOf(id, olds);
      const found = yield* observe(output?.moduleId, output?.name ?? name);
      if (found === undefined) return undefined;
      const attrs = yield* toAttrs(found.module, {
        apiVersion: output?.apiVersion ?? olds?.apiVersion,
        secretsHash: output?.secretsHash,
      });
      // No metadata to mark ownership: the ID in state, the previous
      // generation's ID, or the generated name proves the module is ours.
      const owned =
        found.byId ||
        (previous !== undefined && previous.moduleId === found.module.id) ||
        found.module.name === physicalName;
      return owned ? attrs : Unowned(attrs);
    }),

    list: Effect.fn(function* () {
      const owned = (yield* listModules()).filter(
        (module) => module.id !== undefined && hasPhysicalNameShape(module.name, MAX_NAME_LENGTH),
      );
      return yield* Effect.forEach(owned, (module) =>
        toAttrs(module, { apiVersion: undefined, secretsHash: undefined }),
      );
    }),

    reconcile: Effect.fn(function* ({ id, news, output }) {
      const { name } = yield* identityOf(id, news);
      const dependencies = (news.dependencies ?? []).map(parseDependency);
      const secrets = desiredSecrets(news.secrets);
      const secretsHash = yield* hashSecrets(name, secrets);

      // Observe: by the ID in state, else by the name.
      let module: ObservedModule | undefined = (yield* observe(output?.moduleId, name))?.module;
      let fresh = false;

      // Ensure: create with everything. Names are unique in the tenant: a
      // concurrent create answers 409, observe the winner.
      if (module === undefined) {
        const created = yield* modules
          .createActionModule({
            name,
            code: news.code,
            dependencies,
            secrets,
            ...(news.apiVersion !== undefined ? { api_version: news.apiVersion } : {}),
          })
          .pipe(
            Effect.map((made) => ({ module: made as ObservedModule, fresh: true })),
            Effect.catchTag("ActionModuleNameTaken", (conflict) =>
              findByName(name).pipe(
                Effect.flatMap((found) =>
                  found === undefined
                    ? Effect.fail(conflict)
                    : Effect.succeed({ module: found as ObservedModule, fresh: false }),
                ),
              ),
            ),
          );
        module = created.module;
        fresh = created.fresh;
      }
      const moduleId = module.id!;

      // Sync the draft: PATCH only what differs from what Auth0 holds.
      // Secret values are never returned: they are re-sent when their names
      // differ or the hash of what was last sent differs.
      if (!fresh) {
        const delta: Omit<modules.UpdateActionModuleRequest, "id"> = {
          ...(module.code !== news.code ? { code: news.code } : {}),
          ...(sameDependencies(module.dependencies, dependencies) ? {} : { dependencies }),
          ...(sameSecretNames(module.secrets, secrets) && output?.secretsHash === secretsHash
            ? {}
            : { secrets }),
        };
        if (Object.keys(delta).length > 0) {
          module = yield* modules.updateActionModule({ id: moduleId, ...delta });
        }
      }

      // Publish when the draft holds changes no version has (a fresh module
      // has no version yet), then read the module with its latest version.
      const latest = "latest_version" in module ? module.latest_version : undefined;
      if (module.all_changes_published !== true || latest?.id === undefined) {
        yield* modules.createActionModuleVersion({ id: moduleId });
        module = yield* modules.getActionModule({ id: moduleId });
      }

      return yield* toAttrs(module, { apiVersion: news.apiVersion, secretsHash });
    }),

    delete: Effect.fn(function* ({ output }) {
      // Auth0 refuses (412) while a deployed Action version imports the
      // module: the Actions of the stack delete first, wait for them.
      yield* modules.deleteActionModule({ id: output.moduleId }).pipe(
        Effect.retry({
          while: (error) => error._tag === "ActionModuleInUse",
          schedule: Schedule.spaced("3 seconds"),
          times: 8,
        }),
        Effect.catchTag("ActionModuleNotFound", () => Effect.void),
      );
    }),
  });

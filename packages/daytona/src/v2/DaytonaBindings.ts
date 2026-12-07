/**
 * How a Daytona v2 binding reaches Daytona from its host.
 *
 * Daytona v2 issues no workload identity tokens and trusts none from other
 * platforms, so there is no identity to federate. Every host, whether a
 * `DaytonaV2.Sandbox`, a Cloudflare Worker, a Lambda or a container, gets keys
 * created for it instead: {@link Bind} mints one `DaytonaV2.ProjectApiKey`
 * (or `DaytonaV2.OrgApiKey`) per binding on the host, named
 * `<host><purpose>ApiKey`, with only the permissions that binding's operations
 * need, and binds its token into the host's env as `Redacted`. The key is
 * revoked when the binding or its host is removed. The deployer's own
 * credentials never reach a host. Minting takes a signed-in user session; a
 * binding that accepts an existing key ({@link ExistingApiKey}) deploys
 * without one.
 *
 * The keys are project-wide. A Daytona v2 API key holds project (or
 * organization) permissions only, with no scoping to one sandbox, secret or
 * volume. Sandbox access tokens are scoped to one sandbox, but they expire
 * within 24 hours and can't be refreshed, so a host needs a project key to
 * mint them.
 *
 * Import it as a namespace. A binding gets its `bind` from {@link Bind} when
 * its layer is built, binds a key for each resource it is given, and runs its
 * operations with {@link withCredentials}. `bind` runs in both phases: at
 * deploy it mints the key, and in the host it reads the key back from the
 * env.
 *
 * ```ts
 * import { DaytonaBindings, type Sandbox } from "@alchemy.run/daytona/v2";
 * import * as sandboxes from "@distilled.cloud/daytona/v2/sandboxes";
 * import * as Effect from "effect/Effect";
 *
 * Effect.gen(function* () {
 *   const bind = yield* DaytonaBindings.Bind;
 *   return Effect.fn(function* (sandbox: Sandbox) {
 *     const key = yield* bind`${sandbox}Connect`({
 *       permissions: ["read:sandboxes", "write:sandboxes"],
 *     });
 *     const authorize = DaytonaBindings.withCredentials(key);
 *     const sandboxId = yield* sandbox.sandboxId;
 *     return {
 *       get: () =>
 *         Effect.flatMap(sandboxId, (sandbox_id) =>
 *           authorize(sandboxes.getSandbox({ sandbox_id })),
 *         ),
 *     };
 *   });
 * })
 * ```
 */
import * as apiKeys from "@distilled.cloud/daytona/v2/api_keys";
import {
  check,
  type Config,
  Credentials,
  DEFAULT_API_BASE_URL,
  type Endpoints,
} from "@distilled.cloud/daytona/v2/Credentials";
import { TokenRequestFailed } from "@distilled.cloud/daytona/v2/Errors";
import * as Binding from "alchemy/Binding";
import * as Output from "alchemy/Output";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import { createInternalTags } from "alchemy/Tags";
import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import type * as HttpClient from "effect/http/HttpClient";
import * as Layer from "effect/Layer";
import type * as Redacted from "effect/Redacted";
import { toLabels } from "./internal/Labels.ts";
import { OrgApiKey } from "./OrgApiKey.ts";
import { ProjectApiKey } from "./ProjectApiKey.ts";

/** A binding that calls project endpoints through a project API key. */
export interface ProjectBinding {
  /**
   * The project permissions the binding's operations need (`read:sandboxes`,
   * `write:secrets`, …). The binding's key holds exactly these.
   */
  readonly permissions: ReadonlyArray<string>;
}

/** A {@link ProjectBinding} that may use a key the user already holds. */
export interface ExistingKeyBinding extends ProjectBinding {
  /** Use this key instead of minting one; `undefined` mints one. */
  readonly apiKey: ExistingApiKey | undefined;
}

/** A binding that calls organization endpoints through an organization API key. */
export interface OrganizationBinding {
  /**
   * The organization permissions the binding's operations need (`read:audit`,
   * `read:regions`, …). The binding's key holds exactly these.
   */
  readonly orgPermissions: ReadonlyArray<string>;
}

/** What a Daytona v2 binding attaches to its host. */
export type HostBinding = ProjectBinding | ExistingKeyBinding | OrganizationBinding;

/**
 * An existing Daytona v2 project API key a binding uses instead of minting its
 * own. Minting a key needs a user session at deploy; an existing key does not,
 * so stacks that hold one can deploy from CI. Read it with `Config.Redacted`
 * in the host's init so Alchemy binds it to the host as a secret.
 */
export interface ExistingApiKey extends Pick<
  Endpoints,
  "apiBaseUrl" | "toolboxBaseUrl" | "region"
> {
  readonly apiKey: Redacted.Redacted<string>;
}

/** The key {@link Bind} bound into the host, read back at run time. */
export interface BoundCredentials {
  /** The key and the endpoints it belongs to. */
  readonly config: Effect.Effect<Config, never, RuntimeContext>;
}

/** A project key bound into the host. */
export interface BoundProjectKey<E = never> extends BoundCredentials {
  /** The project the key acts on. */
  readonly projectId: Effect.Effect<string, E, RuntimeContext>;
  /** The organization the key acts on, when known. */
  readonly orgId: Effect.Effect<string | undefined, E, RuntimeContext>;
}

/** An organization key bound into the host. */
export interface BoundOrganizationKey extends BoundCredentials {
  /** The organization the key acts on. */
  readonly orgId: Effect.Effect<string, never, RuntimeContext>;
}

/** The function `bind` returns for one key; its result follows the binding's shape. */
export interface BindKey {
  (data: ExistingKeyBinding): Effect.Effect<BoundProjectKey<apiKeys.GetCurrentApiKeyError>>;
  (data: ProjectBinding): Effect.Effect<BoundProjectKey>;
  (data: OrganizationBinding): Effect.Effect<BoundOrganizationKey>;
}

/**
 * The signature {@link Bind} yields. The label names the key: its text with
 * each interpolated resource's logical ID, so ``bind`${sandbox}Connect` `` on
 * host `Api` for sandbox `Target` mints `ApiTargetConnectApiKey`.
 */
export type BindHost = (
  label: TemplateStringsArray,
  ...args: ReadonlyArray<{ readonly LogicalId: string } | string>
) => BindKey;

const purposeOf = (
  label: TemplateStringsArray,
  args: ReadonlyArray<{ readonly LogicalId: string } | string>,
) =>
  label.reduce((purpose, text, i) => {
    const arg = args[i - 1];
    return `${purpose}${arg === undefined ? "" : typeof arg === "string" ? arg : arg.LogicalId}${text}`;
  }, "");

const existingConfig = (key: ExistingApiKey): Config => {
  const apiBaseUrl = key.apiBaseUrl ?? DEFAULT_API_BASE_URL;
  return {
    token: key.apiKey,
    apiBaseUrl,
    toolboxBaseUrl: key.toolboxBaseUrl ?? `${apiBaseUrl.trim().replace(/\/+$/, "")}/toolbox`,
    ...(key.region !== undefined ? { region: key.region } : {}),
  };
};

/**
 * The `bind` for a binding's layer: yield it while the layer is built, then
 * call it from the returned function for each key the binding needs. On a
 * host it mints the binding's key at deploy and binds it into the host; in
 * the deployed host it reads the key back. With no host (a script or a
 * deploy-time Action) the key is minted in the stack itself.
 */
export const Bind: Effect.Effect<BindHost> = Effect.gen(function* () {
  // Yielding the resource classes erases their `Providers` requirement; the
  // stack satisfies it at plan time.
  const ProjectKey = yield* ProjectApiKey;
  const OrgKey = yield* OrgApiKey;

  const bindOrganization = Effect.fn(function* (purpose: string, data: OrganizationBinding) {
    const host = yield* Binding.Host;
    const key = yield* OrgKey(`${host?.LogicalId ?? ""}${purpose}OrgApiKey`, {
      permissions: [...data.orgPermissions],
    });
    const token = yield* key.token;
    const apiBaseUrl = yield* key.apiBaseUrl;
    const orgId = yield* key.orgId;
    return {
      config: Effect.gen(function* () {
        const bearer = yield* token;
        const base = yield* apiBaseUrl;
        return {
          token: bearer,
          apiBaseUrl: base,
          toolboxBaseUrl: `${base.replace(/\/+$/, "")}/toolbox`,
        } satisfies Config;
      }),
      orgId,
    } satisfies BoundOrganizationKey;
  });

  const bindProject = Effect.fn(function* (purpose: string, data: ProjectBinding) {
    const host = yield* Binding.Host;
    // Opt out of v0 key sync so a host's key never gets Daytona's default
    // `sync_to_v0: true` organization-wide v0 read copy.
    const key = yield* ProjectKey(`${host?.LogicalId ?? ""}${purpose}ApiKey`, {
      permissions: [...data.permissions],
      syncToV0: false,
    });
    const token = yield* key.token;
    const apiBaseUrl = yield* key.apiBaseUrl;
    const toolboxBaseUrl = yield* key.toolboxBaseUrl;
    const region = yield* key.region;
    const projectId = yield* key.projectId;
    const orgId = yield* key.orgId;
    return {
      config: Effect.gen(function* () {
        const bearer = yield* token;
        const api = yield* apiBaseUrl;
        const toolbox = yield* toolboxBaseUrl;
        const regionId = yield* region;
        return {
          token: bearer,
          apiBaseUrl: api,
          toolboxBaseUrl: toolbox,
          ...(regionId !== undefined ? { region: regionId } : {}),
        } satisfies Config;
      }),
      projectId,
      orgId,
    } satisfies BoundProjectKey;
  });

  const bindExisting = (
    existing: ExistingApiKey,
  ): BoundProjectKey<apiKeys.GetCurrentApiKeyError> => {
    const config = Effect.succeed(existingConfig(existing));
    const current = withCredentials({ config })(apiKeys.getCurrentApiKey({}));
    return {
      config,
      projectId: Effect.map(current, (k) => k.project_id),
      orgId: Effect.map(current, (k) => k.context.org_id),
    };
  };

  return (label, ...args) => {
    const purpose = purposeOf(label, args);
    function bindKey(
      data: ExistingKeyBinding,
    ): Effect.Effect<BoundProjectKey<apiKeys.GetCurrentApiKeyError>>;
    function bindKey(data: ProjectBinding): Effect.Effect<BoundProjectKey>;
    function bindKey(data: OrganizationBinding): Effect.Effect<BoundOrganizationKey>;
    function bindKey(
      data: HostBinding,
    ): Effect.Effect<BoundProjectKey<apiKeys.GetCurrentApiKeyError> | BoundOrganizationKey> {
      if ("orgPermissions" in data) return bindOrganization(purpose, data);
      if ("apiKey" in data && data.apiKey !== undefined) {
        return Effect.succeed(bindExisting(data.apiKey));
      }
      return bindProject(purpose, data);
    }
    return bindKey;
  };
});

/**
 * Run Daytona v2 operations with the key {@link Bind} bound into the host:
 * reads it from the host's env at run time and provides `Credentials` and an
 * `HttpClient`. A malformed key fails the call with `TokenRequestFailed`, the
 * error every Daytona operation already carries for credentials that can't be
 * resolved.
 */
export const withCredentials =
  (key: BoundCredentials) =>
  <A, E, R>(
    effect: Effect.Effect<A, E, R>,
  ): Effect.Effect<A, E, Exclude<R, Credentials | HttpClient.HttpClient> | RuntimeContext> =>
    Effect.gen(function* () {
      const config = yield* key.config;
      const credentials = Layer.succeed(
        Credentials,
        check(config).pipe(
          Effect.mapError(
            (error) =>
              new TokenRequestFailed({
                message: `The Daytona v2 key bound into this host is invalid: ${error.message}`,
              }),
          ),
        ),
      );
      return yield* effect.pipe(Effect.provide(Layer.mergeAll(credentials, FetchHttpClient.layer)));
    });

/**
 * Ownership labels a runtime binding applies to created sandboxes:
 * `alchemy.stack`, `alchemy.stage`, and `alchemy.id`.
 */
export const makeOwnerLabels = Effect.gen(function* () {
  const host = yield* Binding.Host;
  const id = host?.LogicalId ?? "";
  // `Output.bind` declares `RuntimeContext`, but a binding's init runs before
  // the host provides it; v0's `makeOwnerLabels` erases it the same way. The
  // returned effect is only run inside a deployed host, where it is provided.
  const owner = Output.fromEffect(createInternalTags(id)) as unknown as {
    bind(key: string): Effect.Effect<Effect.Effect<Record<string, string>, never, RuntimeContext>>;
  };
  const tags = yield* owner.bind(`${id}DaytonaV2Owner`);
  return Effect.map(tags, (labels) => toLabels(labels));
});

/** User labels with Alchemy owner labels on top (`alchemy.*` cannot be overwritten). */
export const withOwnerLabels = (
  user: Record<string, string | undefined> | undefined,
  owner: Record<string, string>,
) => ({
  ...Object.fromEntries(
    Object.entries(user ?? {}).filter(
      (entry): entry is [string, string] =>
        entry[1] !== undefined && !entry[0].startsWith("alchemy."),
    ),
  ),
  ...owner,
});

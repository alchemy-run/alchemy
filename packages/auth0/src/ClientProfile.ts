import * as modules from "@distilled.cloud/auth0/unstable/auth0";
import { Unowned } from "alchemy/AdoptPolicy";
import { isResolved } from "alchemy/Diff";
import { createPhysicalName } from "alchemy/PhysicalName";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import { hasPhysicalNameShape } from "./Ownership.ts";
import type { Providers } from "./Providers.ts";

/** How matched applications handle organizations. */
export type ClientProfileOrganizationUsage = "deny" | "allow" | "require";

/** When an organization is required, how matched applications prompt for it. */
export type ClientProfileOrganizationRequireBehavior =
  | "no_prompt"
  | "pre_login_prompt"
  | "post_login_prompt";

/** A way to find a user's organization. */
export type ClientProfileOrganizationDiscoveryMethod = "email" | "organization_name";

/** An optional OIDC scope matched applications may request. */
export type ClientProfileOidcScope = "profile" | "email" | "address" | "phone";

/** Refresh token lifetimes, in seconds, for matched applications. */
export interface ClientProfileRefreshToken {
  /** Absolute lifetime of a refresh token. */
  tokenLifetime?: number;
  /** Lifetime of a refresh token that is not used. */
  idleTokenLifetime?: number;
  /** Leeway for reusing a rotated refresh token. */
  leeway?: number;
}

/** Whether matched applications get ID tokens and the UserInfo endpoint, and which scopes. */
export interface ClientProfileOidcSupport {
  /** Whether matched applications may use OIDC (ID tokens, UserInfo). */
  isAllowed: boolean;
  /** Allow every supported OIDC scope. Mutually exclusive with `allowedScopes`. */
  allowAllScopes?: boolean;
  /** The OIDC scopes matched applications may request. Mutually exclusive with `allowAllScopes`. */
  allowedScopes?: ClientProfileOidcScope[];
}

/**
 * The defaults a profile applies to the applications it matches. A setting
 * left out falls back to each application's own.
 */
export interface ClientProfileSettings {
  /** Refresh token lifetimes. */
  refreshToken?: ClientProfileRefreshToken;
  /** How matched applications handle organizations. */
  organizationUsage?: ClientProfileOrganizationUsage;
  /** How matched applications prompt for a required organization. */
  organizationRequireBehavior?: ClientProfileOrganizationRequireBehavior;
  /** How matched applications find a user's organization. */
  organizationDiscoveryMethods?: ClientProfileOrganizationDiscoveryMethod[];
  /** Whether matched applications require proof of possession (DPoP or mTLS) by default. */
  requireProofOfPossession?: boolean;
  /** OIDC support for matched applications. */
  oidcSupport?: ClientProfileOidcSupport;
}

export interface ClientProfileProps extends ClientProfileSettings {
  /**
   * Name of the profile. Alchemy generates one from the stack, stage and
   * logical ID when omitted; only a profile with such a name is listed by
   * `alchemy nuke`.
   */
  name?: string;
  /** Description of the profile. */
  description?: string;
}

export interface ClientProfileAttributes extends ClientProfileSettings {
  /** ID of the profile (`cpr_…`). */
  profileId: string;
  /** Name of the profile. */
  name: string;
  /** Description of the profile. */
  description: string | undefined;
}

export type ClientProfile = Resource<
  "Auth0.ClientProfile",
  ClientProfileProps,
  ClientProfileAttributes,
  never,
  Providers
>;

/**
 * The defaults Auth0 applies to applications registered dynamically from a
 * Client ID Metadata Document (see {@link CimdClient}): refresh token
 * lifetimes, organization behavior, proof of possession and OIDC support.
 * Applications registered by an admin keep their own settings.
 *
 * Early Access: a tenant holds at most one profile, so a second one (or
 * one created outside this stack) fails with `ClientProfileLimitExceeded`.
 * Every setting updates in place; a setting left out falls back to each
 * application's own.
 *
 * @see https://auth0.com/docs/api/management/v2/client-profiles/post-client-profiles
 *
 * ### Setting defaults for CIMD applications
 * **Example:** Allow organizations and short-lived refresh tokens
 * ```typescript
 * yield* Auth0.ClientProfile("CimdDefaults", {
 *   description: "Defaults for agents that register themselves",
 *   organizationUsage: "allow",
 *   refreshToken: { tokenLifetime: 86400, idleTokenLifetime: 3600 },
 * });
 * ```
 *
 * **Example:** Require proof of possession and limit OIDC scopes
 * ```typescript
 * yield* Auth0.ClientProfile("CimdDefaults", {
 *   requireProofOfPossession: true,
 *   oidcSupport: { isAllowed: true, allowedScopes: ["profile", "email"] },
 * });
 * ```
 *
 * @resource
 * @product Applications
 */
export const ClientProfile = Resource<ClientProfile>("Auth0.ClientProfile");

/** The only matching rule Auth0 accepts today: applications registered from a CIMD by the client. */
const APPLY_POLICY: modules.ClientProfileApplyPolicy = {
  external_metadata_type: "cimd",
  external_metadata_created_by: "client",
};

const lifetime = (seconds: number | undefined) =>
  seconds === undefined ? {} : { default_value: seconds };

/** The settings as the API's `client_configuration`; settings left out are absent. */
const wireConfiguration = (
  settings: ClientProfileSettings,
): modules.ClientProfileClientConfiguration => ({
  ...(settings.refreshToken !== undefined
    ? {
        refresh_token: {
          ...(settings.refreshToken.tokenLifetime !== undefined
            ? { token_lifetime: lifetime(settings.refreshToken.tokenLifetime) }
            : {}),
          ...(settings.refreshToken.idleTokenLifetime !== undefined
            ? { idle_token_lifetime: lifetime(settings.refreshToken.idleTokenLifetime) }
            : {}),
          ...(settings.refreshToken.leeway !== undefined
            ? { leeway: lifetime(settings.refreshToken.leeway) }
            : {}),
        },
      }
    : {}),
  ...(settings.organizationUsage !== undefined
    ? { organization_usage: { default_value: settings.organizationUsage } }
    : {}),
  ...(settings.organizationRequireBehavior !== undefined
    ? { organization_require_behavior: { default_value: settings.organizationRequireBehavior } }
    : {}),
  ...(settings.organizationDiscoveryMethods !== undefined
    ? {
        organization_discovery_methods: {
          default_value: [...settings.organizationDiscoveryMethods],
        },
      }
    : {}),
  ...(settings.requireProofOfPossession !== undefined
    ? { require_proof_of_possession: { default_value: settings.requireProofOfPossession } }
    : {}),
  ...(settings.oidcSupport !== undefined
    ? {
        oidc_support: {
          default_value: {
            is_allowed: settings.oidcSupport.isAllowed,
            ...(settings.oidcSupport.allowAllScopes !== undefined
              ? { allow_all_scopes: settings.oidcSupport.allowAllScopes }
              : {}),
            ...(settings.oidcSupport.allowedScopes !== undefined
              ? { allowed_scopes: [...settings.oidcSupport.allowedScopes] }
              : {}),
          },
        },
      }
    : {}),
});

const toSettings = (config: modules.ClientProfileClientConfiguration): ClientProfileSettings => {
  const refresh = config.refresh_token;
  const oidc = config.oidc_support?.default_value;
  return {
    ...(refresh !== undefined
      ? {
          refreshToken: {
            ...(refresh.token_lifetime?.default_value !== undefined
              ? { tokenLifetime: refresh.token_lifetime.default_value }
              : {}),
            ...(refresh.idle_token_lifetime?.default_value !== undefined
              ? { idleTokenLifetime: refresh.idle_token_lifetime.default_value }
              : {}),
            ...(refresh.leeway?.default_value !== undefined
              ? { leeway: refresh.leeway.default_value }
              : {}),
          },
        }
      : {}),
    ...(config.organization_usage?.default_value !== undefined
      ? {
          organizationUsage: config.organization_usage
            .default_value as ClientProfileOrganizationUsage,
        }
      : {}),
    ...(config.organization_require_behavior?.default_value !== undefined
      ? {
          organizationRequireBehavior: config.organization_require_behavior
            .default_value as ClientProfileOrganizationRequireBehavior,
        }
      : {}),
    ...(config.organization_discovery_methods?.default_value !== undefined
      ? {
          organizationDiscoveryMethods: [
            ...config.organization_discovery_methods.default_value,
          ] as ClientProfileOrganizationDiscoveryMethod[],
        }
      : {}),
    ...(config.require_proof_of_possession?.default_value !== undefined
      ? { requireProofOfPossession: config.require_proof_of_possession.default_value }
      : {}),
    ...(oidc !== undefined
      ? {
          oidcSupport: {
            isAllowed: oidc.is_allowed,
            ...(oidc.allow_all_scopes !== undefined
              ? { allowAllScopes: oidc.allow_all_scopes }
              : {}),
            ...(oidc.allowed_scopes !== undefined
              ? { allowedScopes: [...oidc.allowed_scopes] as ClientProfileOidcScope[] }
              : {}),
          },
        }
      : {}),
  };
};

/** JSON with object keys sorted and list order ignored, so equal settings compare equal. */
const canonical = (value: unknown): unknown =>
  Array.isArray(value)
    ? value.map(canonical).sort((a, b) => (JSON.stringify(a) < JSON.stringify(b) ? -1 : 1))
    : value !== null && typeof value === "object"
      ? Object.fromEntries(
          Object.entries(value)
            .filter(([, v]) => v !== undefined)
            .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
            .map(([k, v]) => [k, canonical(v)]),
        )
      : value;

/** PATCH replaces `client_configuration` as a whole, so it is compared exactly. */
const sameJson = (a: unknown, b: unknown) =>
  JSON.stringify(canonical(a ?? {})) === JSON.stringify(canonical(b ?? {}));

const toAttrs = (profile: modules.ClientProfile): ClientProfileAttributes => ({
  profileId: profile.id,
  name: profile.name,
  description: profile.description ?? undefined,
  ...toSettings(profile.client_configuration ?? {}),
});

/** Get a profile by its ID; `undefined` when missing. */
const getProfile = (profileId: string) =>
  modules
    .getClientProfile({ id: profileId })
    .pipe(Effect.catchTag("ClientProfileNotFound", () => Effect.undefined));

const listProfiles = modules.getClientProfiles.items({}).pipe(
  Stream.runCollect,
  Effect.map((profiles) => Array.from(profiles) as modules.ClientProfile[]),
);

/** The identity this resource claims: its name. */
const identityOf = Effect.fn(function* (id: string, props: ClientProfileProps | undefined) {
  const physicalName = yield* createPhysicalName({ id });
  // Props of an interrupted create can hold holes where unresolved
  // references were stripped: only a string is an explicit value.
  return {
    physicalName,
    name: typeof props?.name === "string" ? props.name : physicalName,
  };
});

/** By the ID in state, else by the name this resource claims. */
const observe = Effect.fn(function* (profileId: string | undefined, name: string) {
  if (profileId !== undefined) {
    const byId = yield* getProfile(profileId);
    if (byId !== undefined) return { profile: byId, byId: true };
  }
  const byName = (yield* listProfiles).find((profile) => profile.name === name);
  return byName === undefined ? undefined : { profile: byName, byId: false };
});

export const ClientProfileProvider = () =>
  Provider.succeed(ClientProfile, {
    stables: ["profileId"],

    diff: Effect.fn(function* ({ news }) {
      if (!isResolved(news)) return undefined;
      // Every setting, the name included, updates in place.
      return undefined;
    }),

    read: Effect.fn(function* ({ id, olds, output, previous }) {
      const { physicalName, name } = yield* identityOf(id, olds);
      const found = yield* observe(output?.profileId, output?.name ?? name);
      if (found === undefined) return undefined;
      const attrs = toAttrs(found.profile);
      // No metadata to mark ownership: the ID in state, the previous
      // generation's ID, or the generated name proves the profile is ours.
      const owned =
        found.byId ||
        (previous !== undefined && previous.profileId === found.profile.id) ||
        found.profile.name === physicalName;
      return owned ? attrs : Unowned(attrs);
    }),

    list: Effect.fn(function* () {
      return (yield* listProfiles)
        .filter((profile) => hasPhysicalNameShape(profile.name))
        .map(toAttrs);
    }),

    reconcile: Effect.fn(function* ({ id, news, output }) {
      const { name } = yield* identityOf(id, news);
      const configuration = wireConfiguration(news);
      const description = news.description ?? null;

      // Observe: by the ID in state, else by the name.
      let profile = (yield* observe(output?.profileId, name))?.profile;

      // Ensure: create with every setting at once. A tenant holds one
      // profile: a second answers ClientProfileLimitExceeded.
      if (profile === undefined) {
        profile = yield* modules.createClientProfile({
          name,
          ...(news.description !== undefined ? { description: news.description } : {}),
          client_configuration: configuration,
          apply_policy: APPLY_POLICY,
        });
      }

      // Sync: PATCH what differs from what Auth0 holds. The configuration
      // is replaced as a whole, so settings the props drop are removed.
      const patch: Omit<modules.UpdateClientProfileRequest, "id"> = {};
      if (profile.name !== name) patch.name = name;
      if ((profile.description ?? null) !== description) patch.description = description;
      if (!sameJson(profile.client_configuration, configuration)) {
        patch.client_configuration = configuration;
      }
      if (!sameJson(profile.apply_policy, APPLY_POLICY)) patch.apply_policy = APPLY_POLICY;
      if (Object.keys(patch).length > 0) {
        profile = yield* modules.updateClientProfile({ id: profile.id, ...patch });
      }
      return toAttrs(profile);
    }),

    delete: Effect.fn(function* ({ output }) {
      // Auth0 answers 204 for a profile that is already gone.
      yield* modules.deleteClientProfile({ id: output.profileId });
    }),
  });

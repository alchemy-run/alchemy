import * as auth0 from "@distilled.cloud/auth0";
import { Unowned } from "alchemy/AdoptPolicy";
import { isResolved } from "alchemy/Diff";
import { createPhysicalName } from "alchemy/PhysicalName";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import { sameValue } from "./internal/Compare.ts";
import { hasPhysicalNameShape } from "./Ownership.ts";
import type { Providers } from "./Providers.ts";

/** A feature a connection made from the profile has. */
export type ConnectionProfileFeature =
  | "scim"
  | "universal_logout"
  | "directory_sync"
  | (string & {});

/** Whether an organization's members see, or get, something: never, optionally, or always. */
export type ConnectionProfileOrganizationMode = "none" | "optional" | "required" | (string & {});

/** How connections made from the profile behave in an organization. */
export interface ConnectionProfileOrganization {
  /**
   * Whether the connection shows as a button on the organization's login
   * page.
   * @default "none"
   */
  showAsButton?: ConnectionProfileOrganizationMode;
  /**
   * Whether users who log in with the connection become members of the
   * organization.
   * @default "none"
   */
  assignMembershipOnLogin?: ConnectionProfileOrganizationMode;
}

/** Provisioning of connections made from the profile. */
export interface ConnectionProfileProvisioning {
  /** SCIM: the tokens an identity provider uses to call the SCIM endpoint. */
  scim?: {
    tokens: {
      /** Scopes a SCIM token gets (`get:users`, `post:users`, `patch:users`, …). */
      scopes: string[];
      /** Default lifetime of a token, in seconds; `null` for no expiry. */
      defaultExpiry?: number | null;
      /** Longest lifetime a token may have, in seconds; `null` for no limit. */
      maxAllowedExpiry?: number | null;
    };
  };
  /** Google Workspace directory sync. */
  googleWorkspace?: {
    /** Whether users are synchronized from the directory. */
    syncUsers: boolean;
  };
}

/** Settings for connections of one strategy that replace the profile's own. */
export interface ConnectionProfileStrategyOverride {
  /** Features of connections of this strategy. */
  enabledFeatures?: ConnectionProfileFeature[];
  /** Provisioning of connections of this strategy. */
  provisioning?: ConnectionProfileProvisioning;
}

/** The enterprise strategies a profile can override settings for. */
export type ConnectionProfileStrategy =
  | "pingfederate"
  | "ad"
  | "adfs"
  | "waad"
  | "google_apps"
  | "okta"
  | "oidc"
  | "samlp";

export interface ConnectionProfileProps {
  /**
   * Name of the profile. Updates in place. Alchemy recognizes the profiles
   * it created by their generated name, so a profile with a custom name is
   * never listed by `alchemy nuke`. At most 50 characters.
   * @default `${app}-${id}-${stage}-<suffix>`
   */
  name?: string;
  /**
   * How the connections behave in an organization. When it is left out,
   * Auth0's default applies (`none` for both).
   */
  organization?: ConnectionProfileOrganization;
  /**
   * Template for the names of connections made from the profile, with
   * `{org_id}` replaced by the organization's ID.
   * @default "con-{org_id}-"
   */
  connectionNamePrefixTemplate?: string;
  /**
   * Features of the connections.
   * @default ["scim", "universal_logout", "directory_sync"]
   */
  enabledFeatures?: ConnectionProfileFeature[];
  /** Settings per strategy that replace the profile's own. */
  strategyOverrides?: Partial<Record<ConnectionProfileStrategy, ConnectionProfileStrategyOverride>>;
  /**
   * Provisioning of the connections. When it is left out, Auth0's default
   * applies: SCIM tokens with every user scope and no expiry.
   */
  provisioning?: ConnectionProfileProvisioning;
}

export interface ConnectionProfileAttributes {
  /** ID of the profile (`cop_…`). */
  profileId: string;
  /** Name of the profile. */
  name: string;
  /** How the connections behave in an organization. */
  organization: ConnectionProfileOrganization;
  /** Template for the names of connections made from the profile. */
  connectionNamePrefixTemplate: string | undefined;
  /** Features of the connections. */
  enabledFeatures: string[];
}

export type ConnectionProfile = Resource<
  "Auth0.ConnectionProfile",
  ConnectionProfileProps,
  ConnectionProfileAttributes,
  never,
  Providers
>;

/**
 * A connection profile: the settings of the enterprise connections an
 * organization's administrator creates through self-service SSO (the name
 * template, enabled features such as SCIM and Universal Logout, how the
 * connection behaves in the organization, SCIM token scopes), with
 * per-strategy overrides.
 *
 * Every setting updates in place, the name included. A setting an earlier
 * deploy set and the props no longer do goes back to Auth0's default.
 * Profiles carry no metadata, so Alchemy recognizes the profiles it created
 * by their generated name.
 *
 * @see https://auth0.com/docs/api/management/v2/connection-profiles/post-connection-profiles
 *
 * ### Creating a profile
 * **Example:** SCIM-only connections that join the organization on login
 * ```typescript
 * const profile = yield* Auth0.ConnectionProfile("CustomerSso", {
 *   connectionNamePrefixTemplate: "sso-{org_id}-",
 *   enabledFeatures: ["scim"],
 *   organization: { showAsButton: "optional", assignMembershipOnLogin: "required" },
 *   provisioning: { scim: { tokens: { scopes: ["get:users", "post:users", "patch:users"] } } },
 * });
 * ```
 *
 * ### Overriding settings per strategy
 * **Example:** Universal Logout for OIDC connections only
 * ```typescript
 * const profile = yield* Auth0.ConnectionProfile("CustomerSso", {
 *   enabledFeatures: ["scim"],
 *   strategyOverrides: { oidc: { enabledFeatures: ["scim", "universal_logout"] } },
 * });
 * ```
 *
 * @resource
 * @product Enterprise Connections
 */
export const ConnectionProfile = Resource<ConnectionProfile>("Auth0.ConnectionProfile");

type ObservedProfile =
  | auth0.GetConnectionProfileResponseContent
  | auth0.CreateConnectionProfileResponseContent
  | auth0.UpdateConnectionProfileResponseContent
  | auth0.ConnectionProfile;

/** Auth0 caps `take` at 10 on this list. */
const PAGE_SIZE = 10;
/** Auth0 caps a profile's name at 50 characters. */
const MAX_NAME_LENGTH = 50;

/** The wire settings Alchemy manages. */
interface WireSettings {
  organization?: auth0.ConnectionProfileOrganization;
  connection_name_prefix_template?: string;
  enabled_features?: auth0.ConnectionProfileEnabledFeatures;
  strategy_overrides?: auth0.ConnectionProfileStrategyOverrides;
  provisioning?: auth0.ConnectionProfileStrategyOverridesProvisioning;
}

/**
 * What a setting goes back to when the props drop it: Auth0's defaults for
 * a new profile (observed 2026-12-11). Auth0 accepts no `null` here.
 */
const DEFAULTS: Required<WireSettings> = {
  organization: { show_as_button: "none", assign_membership_on_login: "none" },
  connection_name_prefix_template: "con-{org_id}-",
  enabled_features: ["scim", "universal_logout", "directory_sync"],
  strategy_overrides: {},
  provisioning: {
    scim: {
      tokens: {
        scopes: ["get:users", "post:users", "patch:users", "delete:users", "put:users"],
        default_expiry: null,
        max_allowed_expiry: null,
      },
    },
  },
};

const FIELDS = Object.keys(DEFAULTS) as Array<keyof WireSettings>;

const wireProvisioning = (
  provisioning: ConnectionProfileProvisioning,
): auth0.ConnectionProfileStrategyOverridesProvisioning => ({
  ...(provisioning.scim !== undefined
    ? {
        scim: {
          tokens: {
            scopes: provisioning.scim.tokens.scopes,
            ...(provisioning.scim.tokens.defaultExpiry !== undefined
              ? { default_expiry: provisioning.scim.tokens.defaultExpiry }
              : {}),
            ...(provisioning.scim.tokens.maxAllowedExpiry !== undefined
              ? { max_allowed_expiry: provisioning.scim.tokens.maxAllowedExpiry }
              : {}),
          },
        },
      }
    : {}),
  ...(provisioning.googleWorkspace !== undefined
    ? { google_workspace: { sync_users: provisioning.googleWorkspace.syncUsers } }
    : {}),
});

/** The props as the API's fields; settings the props leave out are absent. */
const wireSettings = (props: ConnectionProfileProps): WireSettings => ({
  ...(props.organization !== undefined
    ? {
        organization: {
          ...(props.organization.showAsButton !== undefined
            ? { show_as_button: props.organization.showAsButton }
            : {}),
          ...(props.organization.assignMembershipOnLogin !== undefined
            ? { assign_membership_on_login: props.organization.assignMembershipOnLogin }
            : {}),
        },
      }
    : {}),
  ...(props.connectionNamePrefixTemplate !== undefined
    ? { connection_name_prefix_template: props.connectionNamePrefixTemplate }
    : {}),
  ...(props.enabledFeatures !== undefined ? { enabled_features: props.enabledFeatures } : {}),
  ...(props.strategyOverrides !== undefined
    ? {
        strategy_overrides: Object.fromEntries(
          Object.entries(props.strategyOverrides)
            .filter((entry): entry is [string, ConnectionProfileStrategyOverride] => !!entry[1])
            .map(([strategy, override]) => [
              strategy,
              {
                ...(override.enabledFeatures !== undefined
                  ? { enabled_features: override.enabledFeatures }
                  : {}),
                ...(override.provisioning !== undefined
                  ? { provisioning: wireProvisioning(override.provisioning) }
                  : {}),
              },
            ]),
        ) as auth0.ConnectionProfileStrategyOverrides,
      }
    : {}),
  ...(props.provisioning !== undefined
    ? { provisioning: wireProvisioning(props.provisioning) }
    : {}),
});

/** JSON with object keys sorted, so equal settings compare equal. */
const canonical = (value: unknown): unknown =>
  Array.isArray(value)
    ? value.map(canonical)
    : value !== null && typeof value === "object"
      ? Object.fromEntries(
          Object.entries(value)
            .filter(([, v]) => v !== undefined)
            .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
            .map(([k, v]) => [k, canonical(v)]),
        )
      : value;

const sameJson = (a: unknown, b: unknown) =>
  JSON.stringify(canonical(a ?? {})) === JSON.stringify(canonical(b ?? {}));

/**
 * Whether Auth0 already holds a setting. Strategy overrides compare
 * exactly, so a strategy the props drop is removed; the other settings
 * compare on the keys the props set (Auth0 fills in defaults).
 */
const holds = (field: keyof WireSettings, observed: unknown, desired: unknown) =>
  field === "strategy_overrides" ? sameJson(observed, desired) : sameValue(observed, desired);

const toAttrs = (profile: ObservedProfile): ConnectionProfileAttributes => ({
  profileId: profile.id!,
  name: profile.name ?? "",
  organization: {
    showAsButton: profile.organization?.show_as_button,
    assignMembershipOnLogin: profile.organization?.assign_membership_on_login,
  },
  connectionNamePrefixTemplate: profile.connection_name_prefix_template,
  enabledFeatures: [...(profile.enabled_features ?? [])],
});

/** Get a profile by its ID; `undefined` when missing. */
const getProfile = (profileId: string) =>
  auth0
    .getConnectionProfile({ id: profileId })
    .pipe(Effect.catchTag("ConnectionProfileNotFound", () => Effect.undefined));

const listProfiles = auth0.getConnectionProfiles.items({ take: PAGE_SIZE }).pipe(
  Stream.runCollect,
  Effect.map((profiles) => Array.from(profiles) as auth0.ConnectionProfile[]),
);

/** The identity this resource claims: its name. */
const identityOf = Effect.fn(function* (id: string, props: ConnectionProfileProps | undefined) {
  const physicalName = yield* createPhysicalName({ id, maxLength: MAX_NAME_LENGTH });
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
    if (byId !== undefined) return { profile: byId as ObservedProfile, byId: true };
  }
  const byName = (yield* listProfiles).find(
    (profile) => profile.id !== undefined && profile.name === name,
  );
  return byName === undefined ? undefined : { profile: byName as ObservedProfile, byId: false };
});

export const ConnectionProfileProvider = () =>
  Provider.succeed(ConnectionProfile, {
    stables: ["profileId"],

    diff: Effect.fn(function* ({ news }) {
      if (!isResolved(news)) return undefined;
      // Every setting updates in place.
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
        .filter(
          (profile) =>
            profile.id !== undefined && hasPhysicalNameShape(profile.name, MAX_NAME_LENGTH),
        )
        .map(toAttrs);
    }),

    reconcile: Effect.fn(function* ({ id, news, olds, output }) {
      const { name } = yield* identityOf(id, news);
      const desired = wireSettings(news);
      const previous = olds === undefined ? {} : wireSettings(olds);

      // Observe: by the ID in state, else by the name.
      let profile: ObservedProfile | undefined = (yield* observe(output?.profileId, name))?.profile;

      // Ensure: create with every setting at once (names are not unique).
      if (profile === undefined) {
        profile = yield* auth0.createConnectionProfile({ name, ...desired });
      }
      const profileId = profile.id!;

      // Sync: PATCH what differs from what Auth0 holds. A setting an
      // earlier deploy set and the props no longer do goes back to Auth0's
      // default.
      const observed = profile as WireSettings;
      const patch: Omit<auth0.UpdateConnectionProfileRequest, "id"> = {};
      if (profile.name !== name) patch.name = name;
      for (const field of FIELDS) {
        const want = desired[field];
        if (want !== undefined) {
          if (!holds(field, observed[field], want)) Object.assign(patch, { [field]: want });
        } else if (previous[field] !== undefined && !sameJson(observed[field], DEFAULTS[field])) {
          Object.assign(patch, { [field]: DEFAULTS[field] });
        }
      }
      if (Object.keys(patch).length > 0) {
        profile = yield* auth0.updateConnectionProfile({ id: profileId, ...patch });
      }
      return toAttrs({ ...profile, id: profileId });
    }),

    delete: Effect.fn(function* ({ output }) {
      // Auth0 answers 204 for a profile that is already gone.
      yield* auth0.deleteConnectionProfile({ id: output.profileId });
    }),
  });

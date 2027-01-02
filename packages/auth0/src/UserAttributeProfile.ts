import * as profiles from "@distilled.cloud/auth0/unstable/auth0";
import { Unowned } from "alchemy/AdoptPolicy";
import { isResolved } from "alchemy/Diff";
import { createPhysicalName } from "alchemy/PhysicalName";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import { hasPhysicalNameShape } from "./Ownership.ts";
import type { Providers } from "./Providers.ts";

/** The enterprise strategies a profile can override mappings for. */
export type UserAttributeProfileStrategy =
  | "pingfederate"
  | "ad"
  | "adfs"
  | "waad"
  | "google_apps"
  | "okta"
  | "oidc"
  | "samlp";

/** Where an identity provider's user ID comes from. */
export interface UserAttributeProfileUserIdMapping {
  /**
   * The OIDC claim that holds the user ID (`sub`; a strategy override may
   * also use `oid`, and `google_apps` may use `email`).
   */
  oidcMapping?: string;
  /** The SAML attributes that hold the user ID, in order of preference. */
  samlMapping?: string[];
  /** The SCIM attribute that holds the user ID (`externalId`, `userName`). */
  scimMapping?: string;
}

/** How the profile finds a user's ID in what an identity provider sends. */
export interface UserAttributeProfileUserId extends UserAttributeProfileUserIdMapping {
  /** Mappings per strategy that replace the profile's own. */
  strategyOverrides?: Partial<
    Record<UserAttributeProfileStrategy, UserAttributeProfileUserIdMapping>
  >;
}

/** An OIDC claim an attribute comes from. */
export interface UserAttributeProfileOidcMapping {
  /** The claim, or an expression such as `${context.tokenset.email}`. */
  mapping: string;
  /** The name shown for the claim. */
  displayName?: string;
}

/** Where an attribute comes from in what an identity provider sends. */
export interface UserAttributeProfileAttributeMapping {
  /** The OIDC claim the attribute comes from. */
  oidcMapping?: UserAttributeProfileOidcMapping;
  /** The SAML attributes the attribute comes from, in order of preference. */
  samlMapping?: string[];
  /** The SCIM attribute the attribute comes from (`emails[primary eq true].value`). */
  scimMapping?: string;
}

/** One attribute of the user profile and where it comes from. */
export interface UserAttributeProfileAttribute extends UserAttributeProfileAttributeMapping {
  /** What the attribute holds. */
  description: string;
  /** The label shown for the attribute. */
  label: string;
  /** The Auth0 user profile field the attribute fills (`email`, `name`, …). */
  auth0Mapping: string;
  /**
   * Whether a user profile must have the attribute.
   * @default false
   */
  profileRequired?: boolean;
  /** Mappings per strategy that replace the attribute's own. */
  strategyOverrides?: Partial<
    Record<UserAttributeProfileStrategy, UserAttributeProfileAttributeMapping>
  >;
}

export interface UserAttributeProfileProps {
  /**
   * Name of the profile. Updates in place. Alchemy recognizes the profiles
   * it created by their generated name, so a profile with a custom name is
   * never listed by `alchemy nuke`. At most 128 characters.
   * @default `${app}-${id}-${stage}-<suffix>`
   */
  name?: string;
  /**
   * Where the user ID comes from. A mapping it leaves out gets Auth0's
   * default: OIDC `sub`, SCIM `externalId`, and the SAML `nameidentifier`,
   * `upn` and `name` claims, with no strategy overrides.
   */
  userId?: UserAttributeProfileUserId;
  /**
   * The attributes of the user profile, by name, and where each comes from.
   * At least one. An attribute the props drop is removed.
   */
  userAttributes: Record<string, UserAttributeProfileAttribute>;
}

export interface UserAttributeProfileAttributes {
  /** ID of the profile (`uap_…`). */
  profileId: string;
  /** Name of the profile. */
  name: string;
  /** Names of the profile's attributes. */
  userAttributeNames: string[];
}

export type UserAttributeProfile = Resource<
  "Auth0.UserAttributeProfile",
  UserAttributeProfileProps,
  UserAttributeProfileAttributes,
  never,
  Providers
>;

/**
 * A user attribute profile (Early Access): the user attributes enterprise
 * connections fill in, and where each comes from in what an OIDC, SAML or
 * SCIM identity provider sends, with per-strategy overrides. Self-service
 * SSO uses it to map an organization's identity provider onto Auth0 user
 * profiles.
 *
 * Every setting updates in place, the name included. The attribute map is
 * replaced as a whole, so an attribute the props drop is removed, and a
 * user ID mapping the props drop goes back to Auth0's default. Profiles
 * carry no metadata, so Alchemy recognizes the profiles it created by their
 * generated name.
 *
 * @see https://auth0.com/docs/api/management/v2/user-attribute-profiles/post-user-attribute-profiles
 *
 * ### Creating a profile
 * **Example:** Email and name from any identity provider
 * ```typescript
 * const profile = yield* Auth0.UserAttributeProfile("Workforce", {
 *   userAttributes: {
 *     email: {
 *       description: "Work email",
 *       label: "Email",
 *       auth0Mapping: "email",
 *       profileRequired: true,
 *       oidcMapping: { mapping: "${context.tokenset.email}", displayName: "email" },
 *       samlMapping: ["http://schemas.xmlsoap.org/ws/2005/05/identity/claims/emailaddress"],
 *       scimMapping: "emails[primary eq true].value",
 *     },
 *     name: { description: "Full name", label: "Name", auth0Mapping: "name" },
 *   },
 * });
 * ```
 *
 * ### Mapping the user ID
 * **Example:** Microsoft Entra ID users keyed by their object ID
 * ```typescript
 * const profile = yield* Auth0.UserAttributeProfile("Workforce", {
 *   userId: {
 *     oidcMapping: "sub",
 *     scimMapping: "externalId",
 *     strategyOverrides: { waad: { oidcMapping: "oid" }, samlp: { scimMapping: "userName" } },
 *   },
 *   userAttributes: {
 *     email: { description: "Work email", label: "Email", auth0Mapping: "email" },
 *   },
 * });
 * ```
 *
 * @resource
 * @product Enterprise Connections
 */
export const UserAttributeProfile = Resource<UserAttributeProfile>("Auth0.UserAttributeProfile");

type ObservedProfile = profiles.UserAttributeProfile;

/** Auth0 caps a profile's name at 128 characters. */
const MAX_NAME_LENGTH = 128;
const PAGE_SIZE = 10;

/** Auth0's user ID mapping for a new profile (observed 2026-12-11). */
const DEFAULT_USER_ID = {
  oidc_mapping: "sub",
  saml_mapping: [
    "http://schemas.xmlsoap.org/ws/2005/05/identity/claims/nameidentifier",
    "http://schemas.xmlsoap.org/ws/2005/05/identity/claims/upn",
    "http://schemas.xmlsoap.org/ws/2005/05/identity/claims/name",
  ],
  scim_mapping: "externalId",
  strategy_overrides: {},
} satisfies profiles.UserAttributeProfileUserId;

const definedEntries = <V>(record: Partial<Record<string, V>> | undefined) =>
  Object.entries(record ?? {}).filter((entry): entry is [string, V] => entry[1] !== undefined);

const wireUserIdMapping = (
  mapping: UserAttributeProfileUserIdMapping,
): profiles.UserAttributeProfileStrategyOverridesUserIdMapping => ({
  ...(mapping.oidcMapping !== undefined ? { oidc_mapping: mapping.oidcMapping } : {}),
  ...(mapping.samlMapping !== undefined ? { saml_mapping: mapping.samlMapping } : {}),
  ...(mapping.scimMapping !== undefined ? { scim_mapping: mapping.scimMapping } : {}),
});

/**
 * The whole user ID mapping: what the props set, Auth0's default for the
 * rest. Auth0 merges the top-level mappings on PATCH but replaces the
 * strategy overrides, so sending all of it converges exactly.
 */
const wireUserId = (userId: UserAttributeProfileUserId | undefined) => ({
  oidc_mapping: userId?.oidcMapping ?? DEFAULT_USER_ID.oidc_mapping,
  saml_mapping: userId?.samlMapping ?? DEFAULT_USER_ID.saml_mapping,
  scim_mapping: userId?.scimMapping ?? DEFAULT_USER_ID.scim_mapping,
  strategy_overrides: Object.fromEntries(
    definedEntries(userId?.strategyOverrides).map(([strategy, mapping]) => [
      strategy,
      wireUserIdMapping(mapping),
    ]),
  ) as profiles.UserAttributeProfileStrategyOverridesUserId,
});

const wireAttributeMapping = (
  mapping: UserAttributeProfileAttributeMapping,
): profiles.UserAttributeProfileStrategyOverridesMapping => ({
  ...(mapping.oidcMapping !== undefined
    ? {
        oidc_mapping: {
          mapping: mapping.oidcMapping.mapping,
          ...(mapping.oidcMapping.displayName !== undefined
            ? { display_name: mapping.oidcMapping.displayName }
            : {}),
        },
      }
    : {}),
  ...(mapping.samlMapping !== undefined ? { saml_mapping: mapping.samlMapping } : {}),
  ...(mapping.scimMapping !== undefined ? { scim_mapping: mapping.scimMapping } : {}),
});

const wireAttributes = (
  attributes: Record<string, UserAttributeProfileAttribute>,
): profiles.UserAttributeProfileUserAttributes =>
  Object.fromEntries(
    definedEntries(attributes).map(([name, attribute]) => [
      name,
      {
        description: attribute.description,
        label: attribute.label,
        auth0_mapping: attribute.auth0Mapping,
        profile_required: attribute.profileRequired ?? false,
        ...wireAttributeMapping(attribute),
        ...(attribute.strategyOverrides !== undefined
          ? {
              strategy_overrides: Object.fromEntries(
                definedEntries(attribute.strategyOverrides).map(([strategy, mapping]) => [
                  strategy,
                  wireAttributeMapping(mapping),
                ]),
              ) as profiles.UserAttributeProfileStrategyOverrides,
            }
          : {}),
      },
    ]),
  );

/** JSON with object keys sorted and `undefined` dropped, so equal values compare equal. */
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

const toAttrs = (profile: ObservedProfile): UserAttributeProfileAttributes => ({
  profileId: profile.id!,
  name: profile.name ?? "",
  userAttributeNames: Object.keys(profile.user_attributes ?? {}),
});

/** Get a profile by its ID; `undefined` when missing. */
const getProfile = (profileId: string) =>
  profiles
    .getUserAttributeProfile({ id: profileId })
    .pipe(Effect.catchTag("UserAttributeProfileNotFound", () => Effect.undefined));

const listProfiles = profiles.getUserAttributeProfiles.items({ take: PAGE_SIZE }).pipe(
  Stream.runCollect,
  Effect.map((found) => Array.from(found) as ObservedProfile[]),
);

/** The identity this resource claims: its name. */
const identityOf = Effect.fn(function* (id: string, props: UserAttributeProfileProps | undefined) {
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
  return byName === undefined ? undefined : { profile: byName, byId: false };
});

export const UserAttributeProfileProvider = () =>
  Provider.succeed(UserAttributeProfile, {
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

    reconcile: Effect.fn(function* ({ id, news, output }) {
      const { name } = yield* identityOf(id, news);
      const userId = wireUserId(news.userId);
      const userAttributes = wireAttributes(news.userAttributes);

      // Observe: by the ID in state, else by the name.
      let profile: ObservedProfile | undefined = (yield* observe(output?.profileId, name))?.profile;

      // Ensure: create with every setting at once (names are not unique).
      if (profile === undefined) {
        profile = yield* profiles.createUserAttributeProfile({
          name,
          user_id: userId,
          user_attributes: userAttributes,
        });
      }
      const profileId = profile.id!;

      // Sync: PATCH what differs from what Auth0 holds. The attribute map
      // and the user ID mapping compare exactly, so a dropped attribute or
      // mapping is removed (or goes back to Auth0's default).
      const patch: Omit<profiles.UpdateUserAttributeProfileRequest, "id"> = {};
      if (profile.name !== name) patch.name = name;
      const observedUserId = {
        ...profile.user_id,
        strategy_overrides: profile.user_id?.strategy_overrides ?? {},
      };
      if (!sameJson(observedUserId, userId)) patch.user_id = userId;
      if (!sameJson(profile.user_attributes, userAttributes)) {
        patch.user_attributes = userAttributes;
      }
      if (Object.keys(patch).length > 0) {
        profile = yield* profiles.updateUserAttributeProfile({ id: profileId, ...patch });
      }
      return toAttrs({ ...profile, id: profileId });
    }),

    delete: Effect.fn(function* ({ output }) {
      // Auth0 answers 204 for a profile that is already gone.
      yield* profiles.deleteUserAttributeProfile({ id: output.profileId });
    }),
  });

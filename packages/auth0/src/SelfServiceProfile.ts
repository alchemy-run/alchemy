import * as auth0 from "@distilled.cloud/auth0";
import { Unowned } from "alchemy/AdoptPolicy";
import { deepEqual, isResolved } from "alchemy/Diff";
import { createPhysicalName } from "alchemy/PhysicalName";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import { hasPhysicalNameShape } from "./Ownership.ts";
import type { Providers } from "./Providers.ts";

/** An enterprise identity provider a customer's admin can pick in the setup flow. */
export type SelfServiceProfileStrategy =
  | auth0.SelfServiceProfileAllowedStrategyEnum
  | (string & {});

/** Branding of the self-service SSO setup pages. */
export interface SelfServiceProfileBranding {
  /** URL of the logo shown on the setup pages. */
  logoUrl?: string;
  /** Colors of the setup pages. */
  colors?: {
    /** Primary color, as a hex code, e.g. `#0059d6`. */
    primary: string;
  };
}

/** A user attribute the customer's admin maps from their identity provider. */
export interface SelfServiceProfileUserAttribute {
  /** Name of the attribute, e.g. `email` or `department`. */
  name: string;
  /** Description shown to the admin. */
  description: string;
  /** Whether the admin may leave the attribute unmapped. */
  isOptional: boolean;
}

export interface SelfServiceProfileProps {
  /**
   * Name of the profile. Updates in place. Alchemy recognizes the profiles
   * it created by their generated name, so a profile with a custom name is
   * never listed by `alchemy nuke`.
   * @default `${app}-${id}-${stage}-<suffix>`
   */
  name?: string;
  /**
   * Description of the profile. When it is left out, the description is
   * left as it is (unless an earlier deploy set it, then it is cleared).
   */
  description?: string;
  /**
   * Branding of the setup pages. It replaces the profile's branding as a
   * whole. When it is left out, the branding is left as it is (unless an
   * earlier deploy set it, then it is cleared).
   */
  branding?: SelfServiceProfileBranding;
  /**
   * Identity providers the customer's admin can choose from. When it is
   * left out, Auth0 offers all of them (`oidc`, `samlp`, `waad`,
   * `google-apps`, `adfs`, `okta`, `auth0-samlp`, `okta-samlp`,
   * `keycloak-samlp`, `pingfederate`).
   */
  allowedStrategies?: SelfServiceProfileStrategy[];
  /**
   * User attributes the admin maps from their identity provider. The list
   * replaces the profile's attributes as a whole. When it is left out, the
   * attributes are left as they are (unless an earlier deploy set them,
   * then they are removed).
   */
  userAttributes?: SelfServiceProfileUserAttribute[];
  /**
   * ID of a user attribute profile (Early Access) to use instead of
   * {@link userAttributes}.
   */
  userAttributeProfileId?: string;
}

export interface SelfServiceProfileAttributes {
  /** ID of the profile (`ssp_…`). */
  profileId: string;
  /** Name of the profile. */
  name: string;
  /** Description of the profile. */
  description: string | undefined;
  /** Branding of the setup pages. */
  branding: SelfServiceProfileBranding | undefined;
  /** Identity providers the customer's admin can choose from. */
  allowedStrategies: string[];
  /** User attributes the admin maps. */
  userAttributes: SelfServiceProfileUserAttribute[];
  /** ID of the user attribute profile, if any. */
  userAttributeProfileId: string | undefined;
}

export type SelfServiceProfile = Resource<
  "Auth0.SelfServiceProfile",
  SelfServiceProfileProps,
  SelfServiceProfileAttributes,
  never,
  Providers
>;

/**
 * A self-service SSO profile: the setup flow a B2B customer's admin follows
 * to connect their own identity provider (Okta, Entra ID, Google
 * Workspace, any SAML or OIDC provider) to your tenant. The profile sets
 * the identity providers offered, the user attributes to map and the
 * pages' branding; an SSO ticket created at runtime is the link one
 * customer's admin opens.
 *
 * Every setting updates in place. Profiles carry no metadata, so Alchemy
 * recognizes the profiles it created by their generated name. Self-Service
 * SSO is an Enterprise feature.
 *
 * @see https://auth0.com/docs/authenticate/enterprise-connections/self-service-SSO
 *
 * ### Creating a profile
 * **Example:** Offer SAML and OIDC providers
 * ```typescript
 * const profile = yield* Auth0.SelfServiceProfile("CustomerSso", {
 *   description: "SSO setup for customers",
 *   allowedStrategies: ["samlp", "oidc", "okta", "waad"],
 * });
 * ```
 *
 * ### Mapping attributes and branding
 * **Example:** Require an email and brand the pages
 * ```typescript
 * yield* Auth0.SelfServiceProfile("CustomerSso", {
 *   userAttributes: [
 *     { name: "email", description: "Work email", isOptional: false },
 *     { name: "department", description: "Department", isOptional: true },
 *   ],
 *   branding: {
 *     logoUrl: "https://example.com/logo.png",
 *     colors: { primary: "#0059d6" },
 *   },
 * });
 * ```
 *
 * @resource
 * @product Organizations
 */
export const SelfServiceProfile = Resource<SelfServiceProfile>("Auth0.SelfServiceProfile");

type ObservedProfile =
  | auth0.GetSelfServiceProfileResponseContent
  | auth0.CreateSelfServiceProfileResponseContent
  | auth0.UpdateSelfServiceProfileResponseContent
  | auth0.SelfServiceProfile;

const PAGE_SIZE = 50;

/** Every strategy Auth0 offers when a profile names none. */
const ALL_STRATEGIES: SelfServiceProfileStrategy[] = [
  "oidc",
  "samlp",
  "waad",
  "google-apps",
  "adfs",
  "okta",
  "keycloak-samlp",
  "okta-samlp",
  "auth0-samlp",
  "pingfederate",
];

const brandingToWire = (
  branding: SelfServiceProfileBranding,
): auth0.SelfServiceProfileBrandingProperties => ({
  ...(branding.logoUrl !== undefined ? { logo_url: branding.logoUrl } : {}),
  ...(branding.colors !== undefined ? { colors: { primary: branding.colors.primary } } : {}),
});

const brandingFromWire = (
  branding: auth0.SelfServiceProfileBrandingProperties | undefined | null,
): SelfServiceProfileBranding | undefined =>
  branding === undefined || branding === null
    ? undefined
    : {
        ...(branding.logo_url !== undefined ? { logoUrl: branding.logo_url } : {}),
        ...(branding.colors !== undefined ? { colors: { primary: branding.colors.primary } } : {}),
      };

const attributesToWire = (
  attributes: ReadonlyArray<SelfServiceProfileUserAttribute>,
): auth0.SelfServiceProfileUserAttribute[] =>
  attributes.map((attribute) => ({
    name: attribute.name,
    description: attribute.description,
    is_optional: attribute.isOptional,
  }));

const attributesFromWire = (
  attributes: ReadonlyArray<auth0.SelfServiceProfileUserAttribute> | undefined | null,
): SelfServiceProfileUserAttribute[] =>
  (attributes ?? []).map((attribute) => ({
    name: attribute.name,
    description: attribute.description,
    isOptional: attribute.is_optional,
  }));

const toAttrs = (profile: ObservedProfile): SelfServiceProfileAttributes => ({
  profileId: profile.id!,
  name: profile.name ?? "",
  description: profile.description,
  branding: brandingFromWire(profile.branding),
  allowedStrategies: [...(profile.allowed_strategies ?? [])],
  userAttributes: attributesFromWire(profile.user_attributes),
  userAttributeProfileId: profile.user_attribute_profile_id,
});

/** Get a profile by its ID; `undefined` when missing. */
const getProfile = (profileId: string) =>
  auth0
    .getSelfServiceProfile({ id: profileId })
    .pipe(Effect.catchTag("SelfServiceProfileNotFound", () => Effect.undefined));

// Without `include_totals`, every page is a bare array of profiles.
const listProfiles = auth0.getSelfServiceProfiles.items({ per_page: PAGE_SIZE }).pipe(
  Stream.runCollect,
  Effect.map((profiles) => Array.from(profiles) as auth0.SelfServiceProfile[]),
);

const findByName = Effect.fn(function* (name: string) {
  const profiles = yield* listProfiles;
  return profiles.find((profile) => profile.id !== undefined && profile.name === name);
});

/** The identity this resource claims: its name. */
const identityOf = Effect.fn(function* (id: string, props: SelfServiceProfileProps | undefined) {
  const physicalName = yield* createPhysicalName({ id });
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
  const byName = yield* findByName(name);
  return byName === undefined ? undefined : { profile: byName as ObservedProfile, byId: false };
});

/**
 * The PATCH body that turns the observed profile into the desired one, or
 * an empty body. A field the props leave out is left alone, unless the
 * previous props set it: then it is cleared.
 */
const patchOf = (
  observed: ObservedProfile,
  name: string,
  news: SelfServiceProfileProps,
  olds: SelfServiceProfileProps | undefined,
): Omit<auth0.UpdateSelfServiceProfileRequest, "id"> => {
  const body: Omit<auth0.UpdateSelfServiceProfileRequest, "id"> = {};
  if (observed.name !== name) body.name = name;

  if (news.description !== undefined) {
    if (observed.description !== news.description) body.description = news.description;
  } else if (olds?.description !== undefined && observed.description !== undefined) {
    body.description = null;
  }

  if (news.branding !== undefined) {
    const desired = brandingToWire(news.branding);
    if (!deepEqual(brandingToWire(brandingFromWire(observed.branding) ?? {}), desired)) {
      body.branding = desired;
    }
  } else if (olds?.branding !== undefined && observed.branding !== undefined) {
    body.branding = null;
  }

  const strategies =
    news.allowedStrategies ?? (olds?.allowedStrategies !== undefined ? ALL_STRATEGIES : undefined);
  if (strategies !== undefined) {
    const have = [...(observed.allowed_strategies ?? [])].sort();
    const want = [...new Set(strategies)].sort();
    if (!deepEqual(have, want)) body.allowed_strategies = [...new Set(strategies)];
  }

  if (news.userAttributes !== undefined) {
    const desired = attributesToWire(news.userAttributes);
    if (!deepEqual(attributesToWire(attributesFromWire(observed.user_attributes)), desired)) {
      body.user_attributes = desired;
    }
  } else if (olds?.userAttributes !== undefined && (observed.user_attributes ?? []).length > 0) {
    body.user_attributes = null;
  }

  if (news.userAttributeProfileId !== undefined) {
    if (observed.user_attribute_profile_id !== news.userAttributeProfileId) {
      body.user_attribute_profile_id = news.userAttributeProfileId;
    }
  } else if (
    olds?.userAttributeProfileId !== undefined &&
    observed.user_attribute_profile_id !== undefined
  ) {
    body.user_attribute_profile_id = null;
  }
  return body;
};

export const SelfServiceProfileProvider = () =>
  Provider.succeed(SelfServiceProfile, {
    stables: ["profileId"],
    nuke: { dependsOn: ["Auth0.UserAttributeProfile"] },

    diff: Effect.fn(function* ({ news }) {
      if (!isResolved(news)) return undefined;
      // Every setting updates in place, the name included.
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
      const profiles = yield* listProfiles;
      return profiles
        .filter((profile) => profile.id !== undefined && hasPhysicalNameShape(profile.name))
        .map(toAttrs);
    }),

    reconcile: Effect.fn(function* ({ id, news, olds, output }) {
      const { name } = yield* identityOf(id, news);

      // Observe: by the ID in state, else by the name.
      let profile: ObservedProfile | undefined = (yield* observe(output?.profileId, name))?.profile;

      // Ensure: create with every prop that is set.
      if (profile === undefined) {
        profile = yield* auth0.createSelfServiceProfile({
          name,
          ...(news.description !== undefined ? { description: news.description } : {}),
          ...(news.branding !== undefined ? { branding: brandingToWire(news.branding) } : {}),
          ...(news.allowedStrategies !== undefined
            ? { allowed_strategies: [...new Set(news.allowedStrategies)] }
            : {}),
          ...(news.userAttributes !== undefined
            ? { user_attributes: attributesToWire(news.userAttributes) }
            : {}),
          ...(news.userAttributeProfileId !== undefined
            ? { user_attribute_profile_id: news.userAttributeProfileId }
            : {}),
        });
      }
      const profileId = profile.id!;

      // Sync: PATCH only what differs from what Auth0 holds.
      const body = patchOf(profile, name, news, olds);
      if (Object.keys(body).length > 0) {
        profile = yield* auth0.updateSelfServiceProfile({ id: profileId, ...body });
      }
      return toAttrs({ ...profile, id: profileId });
    }),

    delete: Effect.fn(function* ({ output }) {
      // Auth0 answers 204 for a profile that is already gone.
      yield* auth0.deleteSelfServiceProfile({ id: output.profileId });
    }),
  });

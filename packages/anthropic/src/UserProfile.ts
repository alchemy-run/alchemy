import * as userProfiles from "@distilled.cloud/anthropic/user_profiles";
import { Unowned } from "alchemy/AdoptPolicy";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import { toWire, type Camelize } from "./internal/Case.ts";
import {
  findOwned,
  hasAnyAlchemyMetadata,
  hasOwnershipMetadata,
  jsonEqual,
  ownershipMetadata,
  userMetadata,
} from "./internal/Ownership.ts";
import type { Providers } from "./Providers.ts";

/** What you know about the end user a profile stands for. */
export type UserProfileExternalUser = Camelize<userProfiles.UserProfileExternalUserDetailsParams>;

export interface UserProfileProps {
  /**
   * A label for the profile, shown in the Console. Changing it updates the
   * profile in place.
   * @default no name
   */
  name?: string;
  /**
   * How the end user reaches Claude. `application`: through your product,
   * which decides what they can do. `passthrough`: your product hands the
   * model to them directly, as a model reseller does.
   * @default "application"
   */
  accessType?: "application" | "passthrough";
  /**
   * What you know about the end user: your own id for them, their country,
   * whether they are a person or a business. Fields left out keep their
   * value.
   */
  externalUser?: UserProfileExternalUser;
  /**
   * Your own key-value metadata. Alchemy adds four keys of its own, so at
   * most 12 pairs; keys up to 64 characters, values up to 512.
   */
  metadata?: Record<string, string>;
}

export interface UserProfileAttributes {
  /** The profile's id (`uprof_…`). Send it as a request's `anthropic-user-profile-id`. */
  userProfileId: string;
  /** The profile's label, if it has one. */
  name: string | undefined;
  /** How the end user reaches Claude. */
  accessType: string;
  /**
   * Whether Anthropic has restricted this end user: `unrestricted`,
   * `pending`, `restricted` or `banned`.
   */
  enforcementStatus: string;
  /** Your metadata, without Alchemy's ownership stamp. */
  metadata: Record<string, string>;
  /** When the profile was created, RFC 3339. */
  createdAt: string;
}

/** Props for {@link UserProfile.lookup}: find a profile this stack doesn't manage by its id. */
export interface UserProfileLookup {
  /** The profile's id (`uprof_…`). */
  userProfileId: string;
}

export interface UserProfile extends Resource<
  "Anthropic.UserProfile",
  UserProfileProps,
  UserProfileAttributes,
  never,
  Providers,
  UserProfileLookup
> {}

/**
 * A user profile: one of your end users, as Anthropic knows them. Requests
 * you make on that user's behalf name the profile, so usage policy is
 * applied to the one user rather than to your whole organization.
 *
 * Declare a profile in a stack for a user you know up front: a tenant, a
 * team, a service account of your own. For users who sign up while your app
 * runs, create profiles at run time with {@link CreateUserProfile}.
 *
 * Alchemy stamps its stack, stage and logical ID into the profile's
 * metadata to recognise the profiles it owns.
 * @see https://platform.claude.com/docs/en/api/user-profiles
 *
 * ### Creating a User Profile
 * **Example:** A profile for one tenant
 * ```typescript
 * const acme = yield* Anthropic.UserProfile("Acme", {
 *   name: "Acme Corp",
 *   externalUser: { referenceId: "tenant_42", entityType: "business", country: "US" },
 * });
 * ```
 *
 * **Example:** A profile with metadata
 * ```typescript
 * const acme = yield* Anthropic.UserProfile("Acme", {
 *   metadata: { plan: "enterprise" },
 * });
 * ```
 *
 * ### Looking up an existing profile
 * `UserProfile.lookup` references a profile Alchemy doesn't manage. It is
 * read during plan and deploy, never created, updated or deleted.
 *
 * **Example:** Reference a profile created elsewhere
 * ```typescript
 * const profile = Anthropic.UserProfile.lookup({ userProfileId: "uprof_011CZkZDLs7fYzm1hXNPeRjv" });
 * ```
 *
 * @resource
 * @product User Profile
 */
export const UserProfile = Resource<UserProfile>("Anthropic.UserProfile");

const toAttributes = (profile: userProfiles.UserProfile): UserProfileAttributes => ({
  userProfileId: profile.id,
  name: profile.name ?? undefined,
  accessType: profile.access_type,
  enforcementStatus: profile.enforcement_status,
  metadata: userMetadata(profile.metadata),
  createdAt: profile.created_at,
});

const observeProfile = (userProfileId: string) =>
  userProfiles.getUserProfile({ user_profile_id: userProfileId }).pipe(
    Effect.map((profile): userProfiles.UserProfile | undefined => profile),
    Effect.catchTag("NotFound", () => Effect.undefined),
  );

/** The profile a run that crashed before saving state left behind, if any. */
const findOwnedProfile = (id: string, instanceId: string) =>
  findOwned(id, instanceId, userProfiles.listUserProfiles.items({}));

/** Whether every field the user set already has that value on the profile. */
const externalUserInSync = (
  observed: userProfiles.UserProfileExternalUserDetails,
  desired: Record<string, unknown>,
) =>
  Object.entries(desired).every(([key, value]) =>
    jsonEqual(Object.entries(observed).find(([name]) => name === key)?.[1], value),
  );

export const UserProfileProvider = () =>
  Provider.effect(
    UserProfile,
    Effect.gen(function* () {
      return {
        stables: ["userProfileId", "createdAt"],
        lookup: Effect.fn(function* ({ userProfileId }) {
          const profile = yield* observeProfile(userProfileId);
          return profile === undefined ? undefined : toAttributes(profile);
        }),
        read: Effect.fn(function* ({ id, instanceId, output }) {
          const profile =
            output !== undefined
              ? yield* observeProfile(output.userProfileId)
              : yield* findOwnedProfile(id, instanceId);
          if (profile === undefined) return undefined;
          const attrs = toAttributes(profile);
          const ours =
            output !== undefined || (yield* hasOwnershipMetadata(id, instanceId, profile.metadata));
          return ours ? attrs : Unowned(attrs);
        }),
        reconcile: Effect.fn(function* ({ id, instanceId, news, output, session }) {
          const metadata = { ...news.metadata, ...(yield* ownershipMetadata(id, instanceId)) };
          const externalUser = toWire(news.externalUser ?? {}) as Record<string, unknown>;
          const accessType = news.accessType ?? "application";

          // Observe — the id in state, else a profile a crashed run stamped.
          let profile =
            output !== undefined
              ? yield* observeProfile(output.userProfileId)
              : yield* findOwnedProfile(id, instanceId);

          // Ensure
          if (profile === undefined) {
            yield* session.note(`Creating user profile ${news.name ?? id}...`);
            profile = yield* userProfiles.createUserProfile({
              name: news.name,
              access_type: accessType,
              external_user_details: externalUser,
              metadata,
            });
          }

          // Sync — against what the API reports. The API merges metadata
          // and has no way to remove a key, so a removed key is set empty.
          const stale = Object.keys(profile.metadata).filter((key) => !(key in metadata));
          const metadataChanged =
            stale.length > 0 ||
            Object.entries(metadata).some(([key, value]) => profile?.metadata[key] !== value);
          if (
            (profile.name ?? undefined) !== news.name ||
            profile.access_type !== accessType ||
            metadataChanged ||
            !externalUserInSync(profile.external_user_details, externalUser)
          ) {
            profile = yield* userProfiles.updateUserProfile({
              user_profile_id: profile.id,
              name: news.name ?? null,
              access_type: accessType,
              external_user_details: externalUser,
              metadata: { ...Object.fromEntries(stale.map((key) => [key, ""])), ...metadata },
            });
          }
          return toAttributes(profile);
        }),
        delete: Effect.fn(function* ({ output }) {
          yield* userProfiles
            .deleteUserProfile({ user_profile_id: output.userProfileId })
            .pipe(Effect.catchTag("NotFound", () => Effect.void));
        }),
        list: Effect.fn(function* () {
          const all = yield* Stream.runCollect(userProfiles.listUserProfiles.items({}));
          return Array.from(all)
            .filter((profile) => hasAnyAlchemyMetadata(profile.metadata))
            .map(toAttributes);
        }),
      };
    }),
  );

import type * as userProfiles from "@distilled.cloud/anthropic/user_profiles";
import * as Binding from "alchemy/Binding";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import type * as Effect from "effect/Effect";
import type * as Stream from "effect/Stream";
import type { Body } from "./internal/Request.ts";

/** A user profile as the API reports it. */
export type UserProfileInfo = userProfiles.UserProfile;

/** What to create a profile with. */
export type CreateUserProfileOptions = Body<userProfiles.CreateUserProfileRequest>;

/** What to change on a profile. A field left out is unchanged. */
export type UpdateUserProfileOptions = Omit<
  Body<userProfiles.UpdateUserProfileRequest>,
  "user_profile_id"
>;

/** Which profiles to list, and in what order. */
export type ListUserProfilesOptions = Pick<
  userProfiles.ListUserProfilesRequest,
  "order" | "order_by" | "enforcement_status__"
>;

/** Create a profile per end user, and manage it. */
export interface UserProfilesClient {
  /** Creates a profile for one end user. */
  create(
    options?: CreateUserProfileOptions,
  ): Effect.Effect<UserProfileInfo, userProfiles.CreateUserProfileError, RuntimeContext>;
  /** The profile with this id (`uprof_…`), or `undefined`. */
  get(
    userProfileId: string,
  ): Effect.Effect<UserProfileInfo | undefined, userProfiles.GetUserProfileError, RuntimeContext>;
  /** The workspace's profiles, read page by page as the stream is pulled. */
  list(
    options?: ListUserProfilesOptions,
  ): Stream.Stream<UserProfileInfo, userProfiles.ListUserProfilesError, RuntimeContext>;
  /** Changes a profile. Metadata keys you pass merge into the profile's. */
  update(
    userProfileId: string,
    options: UpdateUserProfileOptions,
  ): Effect.Effect<UserProfileInfo, userProfiles.UpdateUserProfileError, RuntimeContext>;
  /**
   * A short-lived URL to send the end user to, where they complete what
   * Anthropic asks of them (identity verification, for example).
   */
  actionUrl(
    userProfileId: string,
    action: userProfiles.UserProfileEnrollEndUserAction,
  ): Effect.Effect<
    userProfiles.UserProfileActionUrl,
    userProfiles.CreateUserProfileActionUrlError,
    RuntimeContext
  >;
  /** Deletes a profile. Deleting one that is gone succeeds. */
  delete(
    userProfileId: string,
  ): Effect.Effect<void, userProfiles.DeleteUserProfileError, RuntimeContext>;
}

/**
 * Create a user profile for each of your end users from your own code: at
 * sign-up, or the first time a user reaches Claude through your product.
 *
 * Send the profile's id with that user's requests, and usage policy is
 * applied to the one user rather than to your whole organization.
 *
 * Profiles made at run time carry the metadata you give them and are not
 * deleted when the stack is destroyed: delete a user's profile when you
 * delete the user.
 *
 * The host calls the API with the deploying stack's API key, bound into it
 * as a secret: Claude API keys have no scopes and cannot be created through
 * the API, so there is no narrower credential to give it.
 *
 * ### Creating a profile at sign-up
 * **Example:** A profile per user, keyed by your own user id
 * ```typescript
 * export default class Api extends Cloudflare.Worker<Api>()(
 *   "Api",
 *   { main: import.meta.url },
 *   Effect.gen(function* () {
 *     const profiles = yield* Anthropic.CreateUserProfile();
 *     return {
 *       fetch: Effect.gen(function* () {
 *         const request = yield* HttpServerRequest;
 *         const user = (yield* request.json) as { id: string; plan: string };
 *         const profile = yield* profiles.create({
 *           external_user_details: { reference_id: user.id, entity_type: "individual" },
 *           metadata: { plan: user.plan },
 *         });
 *         return yield* HttpServerResponse.json({ profileId: profile.id });
 *       }).pipe(Effect.orDie),
 *     };
 *   }).pipe(Effect.provide(Anthropic.CreateUserProfileHttp)),
 * ) {}
 * ```
 *
 * ### Sending a user to verify
 * **Example:** Get the URL for a restricted user
 * ```typescript
 * const profile = yield* profiles.get(profileId);
 * if (profile?.enforcement_status === "restricted") {
 *   const { url } = yield* profiles.actionUrl(profileId, { type: "enroll_end_user" });
 *   return HttpServerResponse.redirect(url);
 * }
 * ```
 *
 * @binding
 * @product User Profile
 */
export interface CreateUserProfile extends Binding.Service<
  CreateUserProfile,
  "Anthropic.CreateUserProfile",
  () => Effect.Effect<UserProfilesClient>
> {}

export const CreateUserProfile = Binding.Service<CreateUserProfile>("Anthropic.CreateUserProfile");

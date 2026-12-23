import * as userProfiles from "@distilled.cloud/anthropic/user_profiles";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { bindAnthropic } from "./AnthropicBindings.ts";
import { CreateUserProfile, type UserProfilesClient } from "./CreateUserProfile.ts";

/**
 * HTTP implementation of {@link CreateUserProfile}. Works on any host.
 *
 * ### Provide the layer
 * **Example:** On a Worker
 * ```typescript
 * Effect.gen(function* () {
 *   const profiles = yield* Anthropic.CreateUserProfile();
 *   // ...
 * }).pipe(Effect.provide(Anthropic.CreateUserProfileHttp))
 * ```
 *
 * @layer
 * @product User Profile
 * @provides Anthropic.CreateUserProfile
 */
export const CreateUserProfileHttp = Layer.succeed(
  CreateUserProfile,
  Effect.fn("Anthropic.CreateUserProfile")(function* () {
    const auth = yield* bindAnthropic;
    const client: UserProfilesClient = {
      create: (options) => auth.authorize(userProfiles.createUserProfile(options ?? {})),
      get: (userProfileId) =>
        auth.authorize(userProfiles.getUserProfile({ user_profile_id: userProfileId })).pipe(
          Effect.map((profile): userProfiles.UserProfile | undefined => profile),
          Effect.catchTag("NotFound", () => Effect.undefined),
        ),
      list: (options) => auth.authorizeStream(userProfiles.listUserProfiles.items(options ?? {})),
      update: (userProfileId, options) =>
        auth.authorize(
          userProfiles.updateUserProfile({ ...options, user_profile_id: userProfileId }),
        ),
      actionUrl: (userProfileId, action) =>
        auth.authorize(
          userProfiles.createUserProfileActionUrl({ user_profile_id: userProfileId, action }),
        ),
      delete: (userProfileId) =>
        auth.authorize(userProfiles.deleteUserProfile({ user_profile_id: userProfileId })).pipe(
          Effect.asVoid,
          Effect.catchTag("NotFound", () => Effect.void),
        ),
    };
    return client;
  }),
);

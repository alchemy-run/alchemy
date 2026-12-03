import type * as customerProfiles from "@distilled.cloud/aws/customer-profiles";
import * as Binding from "alchemy/Binding";
import type * as Effect from "effect/Effect";
import type { Domain } from "./Domain.ts";

/**
 * Request for {@link BatchGetIntentForProfile}. The bound domain's name is
 * injected as `DomainName`.
 */
export interface BatchGetIntentForProfileRequest extends Omit<
  customerProfiles.BatchGetIntentForProfileRequest,
  "DomainName"
> {}

/**
 * Runtime binding for `profile:BatchGetIntentForProfile`: get the Predictive
 * Intent results for one profile in the bound {@link Domain}.
 *
 * The profile is found by a search key (`KeyName` and `KeyValues`) that must
 * match exactly one profile: no match fails with `ResourceNotFoundException`,
 * more than one with `BadRequestException`. The call succeeds partially. An
 * intent that can't be generated, because its type isn't enabled in the
 * domain's `IntentDefinition` or the profile has too little recent activity,
 * is returned in `Errors` with a `Code`, not as a failure.
 *
 * Provide `AWS.CustomerProfiles.BatchGetIntentForProfileHttp` on the hosting
 * Lambda Function to satisfy the requirement.
 * ### Reading a Profile's Intents
 * **Example:** Get Two Intents for a Profile
 * ```typescript
 * // init: grants profile:BatchGetIntentForProfile on the domain's intents
 * const getIntents = yield* AWS.CustomerProfiles.BatchGetIntentForProfile(domain);
 *
 * // runtime
 * const { Intents, Errors } = yield* getIntents({
 *   IntentDomain: "DEFAULT",
 *   Intents: ["PRICE_SENSITIVITY", "LAST_SEARCH_INTENT"],
 *   KeyName: "_profileId",
 *   KeyValues: [profileId],
 * });
 * ```
 *
 * **Example:** Tell Missing Data from a Disabled Intent
 * ```typescript
 * const { Errors } = yield* getIntents({
 *   IntentDomain: "DEFAULT",
 *   Intents: ["PRICE_SENSITIVITY"],
 *   KeyName: "_profileId",
 *   KeyValues: [profileId],
 * });
 * for (const error of Errors) {
 *   // "INSUFFICIENT_DATA" | "INTENT_NOT_ENABLED" | "INTERNAL_SERVER_ERROR"
 *   yield* Effect.log(`${error.IntentType}: ${error.Code}`);
 * }
 * ```
 *
 * @binding
 */
export interface BatchGetIntentForProfile extends Binding.Service<
  BatchGetIntentForProfile,
  "AWS.CustomerProfiles.BatchGetIntentForProfile",
  (
    domain: Domain,
  ) => Effect.Effect<
    (
      request: BatchGetIntentForProfileRequest,
    ) => Effect.Effect<
      customerProfiles.BatchGetIntentForProfileResponse,
      customerProfiles.BatchGetIntentForProfileError
    >
  >
> {}

export const BatchGetIntentForProfile = Binding.Service<BatchGetIntentForProfile>(
  "AWS.CustomerProfiles.BatchGetIntentForProfile",
);

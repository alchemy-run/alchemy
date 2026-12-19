import * as userProfiles from "@distilled.cloud/anthropic/unstable/beta_user_profiles";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import { bindAnthropic } from "./AnthropicBindings.ts";
import { ReadEligibilityLists, type EligibilityListsClient } from "./ReadEligibilityLists.ts";

/**
 * HTTP implementation of {@link ReadEligibilityLists}. Works on any host.
 *
 * ### Provide the layer
 * **Example:** On a Worker
 * ```typescript
 * Effect.gen(function* () {
 *   const lists = yield* Anthropic.ReadEligibilityLists();
 *   // ...
 * }).pipe(Effect.provide(Anthropic.ReadEligibilityListsHttp))
 * ```
 *
 * @layer
 * @product User Profile
 * @provides Anthropic.ReadEligibilityLists
 */
export const ReadEligibilityListsHttp = Layer.succeed(
  ReadEligibilityLists,
  Effect.fn("Anthropic.ReadEligibilityLists")(function* () {
    const auth = yield* bindAnthropic;
    const client: EligibilityListsClient = {
      list: (policy) => auth.authorizeStream(userProfiles.listEligibilityLists.items({ policy })),
      get: (eligibilityListId) =>
        auth
          .authorize(userProfiles.getEligibilityList({ eligibility_list_id: eligibilityListId }))
          .pipe(
            Effect.map((list): userProfiles.BetaEligibilityList | undefined => list),
            Effect.catchTag("NotFound", () => Effect.undefined),
          ),
      download: (eligibilityListId) =>
        Stream.unwrap(
          auth
            .authorize(
              userProfiles.downloadEligibilityList({ eligibility_list_id: eligibilityListId }),
            )
            .pipe(Effect.map((response) => response.body)),
        ),
    };
    return client;
  }),
);

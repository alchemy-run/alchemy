import type * as customerProfiles from "@distilled.cloud/aws/customer-profiles";
import * as Binding from "alchemy/Binding";
import type * as Effect from "effect/Effect";

/**
 * Runtime binding for `profile:ListIntentTypes`: list the Predictive Intent
 * types that an `IntentDefinition` can enable, grouped by intent domain, each
 * with a description. The list belongs to the service, not to a Customer
 * Profiles domain, so the binding takes no resource.
 *
 * Provide `AWS.CustomerProfiles.ListIntentTypesHttp` on the hosting Lambda
 * Function to satisfy the requirement.
 * ### Listing Intent Types
 * **Example:** List Every Intent Type
 * ```typescript
 * // init: grants profile:ListIntentTypes
 * const listIntentTypes = yield* AWS.CustomerProfiles.ListIntentTypes();
 *
 * // runtime
 * const { Items } = yield* listIntentTypes();
 * for (const group of Items) {
 *   for (const type of group.Types) {
 *     yield* Effect.log(`${group.IntentDomain}/${type.IntentType}: ${type.Description}`);
 *   }
 * }
 * ```
 *
 * **Example:** List the Types of One Intent Domain
 * ```typescript
 * const { Items } = yield* listIntentTypes({ IntentDomain: "DEFAULT" });
 * ```
 *
 * @binding
 */
export interface ListIntentTypes extends Binding.Service<
  ListIntentTypes,
  "AWS.CustomerProfiles.ListIntentTypes",
  () => Effect.Effect<
    (
      request?: customerProfiles.ListIntentTypesRequest,
    ) => Effect.Effect<
      customerProfiles.ListIntentTypesResponse,
      customerProfiles.ListIntentTypesError
    >
  >
> {}

export const ListIntentTypes = Binding.Service<ListIntentTypes>(
  "AWS.CustomerProfiles.ListIntentTypes",
);

import type * as redshift from "@distilled.cloud/aws/redshift";
import * as Binding from "alchemy/Binding";
import type * as Effect from "effect/Effect";

/**
 * Runtime binding for the `ModifyAccountAttributes` operation (IAM action
 * `redshift:ModifyAccountAttributes`).
 *
 * Changes the account-level Redshift settings in the current Region, which
 * are the default for every provisioned cluster and Redshift Serverless
 * namespace that doesn't override them. Today that is the identity
 * configuration: how a federated user's login is handled
 * (`IdentityFederation`) and which system roles identity provider groups can
 * grant (`SystemRolesFederation`). Settings left out of the request are
 * unchanged; a request without `IdentityConfiguration` fails with the typed
 * `ValidationError`.
 *
 * To keep these settings as part of a stack instead, use
 * {@link AccountAttributes}. Provide the implementation with
 * `Effect.provide(AWS.Redshift.ModifyAccountAttributesHttp)`.
 * ### Account Settings
 * **Example:** Log Federated Users in as Database Users
 * ```typescript
 * const modifyAccountAttributes = yield* AWS.Redshift.ModifyAccountAttributes();
 *
 * const { IdentityConfiguration } = yield* modifyAccountAttributes({
 *   IdentityConfiguration: { IdentityFederation: { Mode: "FEDERATED" } },
 * });
 * ```
 *
 * @binding
 */
export interface ModifyAccountAttributes extends Binding.Service<
  ModifyAccountAttributes,
  "AWS.Redshift.ModifyAccountAttributes",
  () => Effect.Effect<
    (
      request: redshift.ModifyAccountAttributesMessage,
    ) => Effect.Effect<
      redshift.ModifyAccountAttributesResult,
      redshift.ModifyAccountAttributesError
    >
  >
> {}
export const ModifyAccountAttributes = Binding.Service<ModifyAccountAttributes>(
  "AWS.Redshift.ModifyAccountAttributes",
);

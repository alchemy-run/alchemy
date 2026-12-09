import type * as external from "@distilled.cloud/aws/backup-external";
import * as Binding from "alchemy/Binding";
import type * as Effect from "effect/Effect";

/**
 * Runtime binding for the `ListResourceProviders` operation (IAM action
 * `backup-external:ListResourceProviders`).
 *
 * Lists the resource providers in the account and Region, optionally only
 * those of one appliance or one provider type. Provide the implementation with
 * `Effect.provide(AWS.BackupExternal.ListResourceProvidersHttp)`.
 * ### Resource Providers
 * **Example:** List The Sources Of An Appliance
 * ```typescript
 * const listResourceProviders = yield* AWS.BackupExternal.ListResourceProviders();
 *
 * const { Items } = yield* listResourceProviders({
 *   ResourceProviderType: "VMWARE_VCENTER",
 * });
 * ```
 *
 * @binding
 */
export interface ListResourceProviders extends Binding.Service<
  ListResourceProviders,
  "AWS.BackupExternal.ListResourceProviders",
  () => Effect.Effect<
    (
      request?: external.ListResourceProvidersInput,
    ) => Effect.Effect<external.ListResourceProvidersOutput, external.ListResourceProvidersError>
  >
> {}
export const ListResourceProviders = Binding.Service<ListResourceProviders>(
  "AWS.BackupExternal.ListResourceProviders",
);

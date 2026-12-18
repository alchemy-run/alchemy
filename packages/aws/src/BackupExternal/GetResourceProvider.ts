import type * as external from "@distilled.cloud/aws/backup-external";
import * as Binding from "alchemy/Binding";
import type * as Effect from "effect/Effect";
import type { ResourceProvider } from "./ResourceProvider.ts";

/**
 * `GetResourceProvider` request with `Arn` injected from the bound {@link ResourceProvider}.
 */
export interface GetResourceProviderRequest extends Omit<
  external.GetResourceProviderInput,
  "Arn"
> {}

/**
 * Runtime binding for the `GetResourceProvider` operation (IAM action
 * `backup-external:GetResourceProvider`).
 *
 * Returns the configuration, metadata and status of the bound
 * {@link ResourceProvider}, including when it last synced and whether its
 * agent is up to date. Provide the implementation with
 * `Effect.provide(AWS.BackupExternal.GetResourceProviderHttp)`.
 * ### Resource Providers
 * **Example:** Check The Last Sync
 * ```typescript
 * const getResourceProvider = yield* AWS.BackupExternal.GetResourceProvider(vcenter);
 *
 * const { Status, LastSyncCompletedAt } = yield* getResourceProvider();
 * ```
 *
 * @binding
 */
export interface GetResourceProvider extends Binding.Service<
  GetResourceProvider,
  "AWS.BackupExternal.GetResourceProvider",
  (
    resourceProvider: ResourceProvider,
  ) => Effect.Effect<
    (
      request?: GetResourceProviderRequest,
    ) => Effect.Effect<external.GetResourceProviderOutput, external.GetResourceProviderError>
  >
> {}
export const GetResourceProvider = Binding.Service<GetResourceProvider>(
  "AWS.BackupExternal.GetResourceProvider",
);

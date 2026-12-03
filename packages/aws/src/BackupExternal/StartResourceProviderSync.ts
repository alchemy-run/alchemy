import type * as external from "@distilled.cloud/aws/backup-external";
import * as Binding from "alchemy/Binding";
import type * as Effect from "effect/Effect";
import type { ResourceProvider } from "./ResourceProvider.ts";

/**
 * `StartResourceProviderSync` request with `Arn` injected from the bound {@link ResourceProvider}.
 */
export interface StartResourceProviderSyncRequest extends Omit<
  external.StartResourceProviderSyncInput,
  "Arn"
> {}

/**
 * Runtime binding for the `StartResourceProviderSync` operation (IAM action
 * `backup-external:StartResourceProviderSync`).
 *
 * Starts a sync of the bound {@link ResourceProvider}: the appliance asks the
 * source what it holds and updates the provider's resource targets. Provide the implementation with
 * `Effect.provide(AWS.BackupExternal.StartResourceProviderSyncHttp)`.
 * ### Resource Providers
 * **Example:** Discover New Virtual Machines
 * ```typescript
 * const startSync = yield* AWS.BackupExternal.StartResourceProviderSync(vcenter);
 *
 * const { SyncStartedAt } = yield* startSync();
 * ```
 *
 * @binding
 */
export interface StartResourceProviderSync extends Binding.Service<
  StartResourceProviderSync,
  "AWS.BackupExternal.StartResourceProviderSync",
  (
    resourceProvider: ResourceProvider,
  ) => Effect.Effect<
    (
      request?: StartResourceProviderSyncRequest,
    ) => Effect.Effect<
      external.StartResourceProviderSyncOutput,
      external.StartResourceProviderSyncError
    >
  >
> {}
export const StartResourceProviderSync = Binding.Service<StartResourceProviderSync>(
  "AWS.BackupExternal.StartResourceProviderSync",
);

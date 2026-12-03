import type * as external from "@distilled.cloud/aws/backup-external";
import * as Binding from "alchemy/Binding";
import type * as Effect from "effect/Effect";
import type { ResourceProvider } from "./ResourceProvider.ts";

/**
 * `StartResourceProviderAgentUpgrade` request with `Arn` injected from the bound {@link ResourceProvider}.
 */
export interface StartResourceProviderAgentUpgradeRequest extends Omit<
  external.StartResourceProviderAgentUpgradeInput,
  "Arn"
> {}

/**
 * Runtime binding for the `StartResourceProviderAgentUpgrade` operation (IAM action
 * `backup-external:StartResourceProviderAgentUpgrade`).
 *
 * Starts an upgrade of the agent of the bound {@link ResourceProvider}. Provide the implementation with
 * `Effect.provide(AWS.BackupExternal.StartResourceProviderAgentUpgradeHttp)`.
 * ### Agents
 * **Example:** Upgrade An Agent Now
 * ```typescript
 * const startAgentUpgrade =
 *   yield* AWS.BackupExternal.StartResourceProviderAgentUpgrade(sqlServer);
 *
 * const { UpgradeStartedAt } = yield* startAgentUpgrade();
 * ```
 *
 * @binding
 */
export interface StartResourceProviderAgentUpgrade extends Binding.Service<
  StartResourceProviderAgentUpgrade,
  "AWS.BackupExternal.StartResourceProviderAgentUpgrade",
  (
    resourceProvider: ResourceProvider,
  ) => Effect.Effect<
    (
      request?: StartResourceProviderAgentUpgradeRequest,
    ) => Effect.Effect<
      external.StartResourceProviderAgentUpgradeOutput,
      external.StartResourceProviderAgentUpgradeError
    >
  >
> {}
export const StartResourceProviderAgentUpgrade = Binding.Service<StartResourceProviderAgentUpgrade>(
  "AWS.BackupExternal.StartResourceProviderAgentUpgrade",
);

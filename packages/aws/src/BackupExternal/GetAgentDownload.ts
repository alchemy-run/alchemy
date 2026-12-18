import type * as external from "@distilled.cloud/aws/backup-external";
import * as Binding from "alchemy/Binding";
import type * as Effect from "effect/Effect";
import type { Appliance } from "./Appliance.ts";

/**
 * `GetAgentDownload` request with `ApplianceArn` injected from the bound {@link Appliance}.
 */
export interface GetAgentDownloadRequest extends Omit<
  external.GetAgentDownloadInput,
  "ApplianceArn"
> {}

/**
 * Runtime binding for the `GetAgentDownload` operation (IAM action
 * `backup-external:GetAgentDownload`).
 *
 * Returns the download URL and version of the agent installer that connects
 * a server to the bound {@link Appliance}, for one platform. Provide the implementation with
 * `Effect.provide(AWS.BackupExternal.GetAgentDownloadHttp)`.
 * ### Agents
 * **Example:** Get The Linux Agent Installer
 * ```typescript
 * const getAgentDownload = yield* AWS.BackupExternal.GetAgentDownload(appliance);
 *
 * const { AgentDownloadUrl, AgentVersion } = yield* getAgentDownload({
 *   Platform: "LINUX_RPM",
 * });
 * ```
 *
 * @binding
 */
export interface GetAgentDownload extends Binding.Service<
  GetAgentDownload,
  "AWS.BackupExternal.GetAgentDownload",
  (
    appliance: Appliance,
  ) => Effect.Effect<
    (
      request: GetAgentDownloadRequest,
    ) => Effect.Effect<external.GetAgentDownloadOutput, external.GetAgentDownloadError>
  >
> {}
export const GetAgentDownload = Binding.Service<GetAgentDownload>(
  "AWS.BackupExternal.GetAgentDownload",
);

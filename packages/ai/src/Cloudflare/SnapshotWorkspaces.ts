/**
 * `AI.Workspaces` in a Cloudflare Container's own disk snapshots.
 *
 * @module
 */
import type * as Duration from "effect/Duration";
import type * as Layer from "effect/Layer";
import { nativeWorkspaces } from "../internal/workspaces.ts";
import type { Workspaces } from "../Workspaces.ts";

/** Options of {@link SnapshotWorkspaces}. */
export interface SnapshotWorkspacesOptions {
  /**
   * How long a sandbox must be idle (no command running) before its disk is
   * saved. A command in that time restarts the wait.
   * @default "10 seconds"
   */
  readonly after?: Duration.Input;
}

/**
 * Keep each sandbox's files in a snapshot of its container's whole disk,
 * installs and build output included. Cloudflare takes it once the sandbox
 * has been idle and when it is suspended, and the sandbox next opens from
 * it. No command pays for it.
 *
 * A snapshot restores only onto the image it was taken on, so a deploy that
 * changes the image starts every sandbox empty, and it expires 30 days
 * after it was last restored. Each sandbox has its own, so no sandbox reads
 * another's files. Memory and running processes are not kept.
 *
 * It fits `AICloudflare.Sandboxes` only: another platform's sandboxes
 * refuse it when they deploy.
 *
 * **Example:** Sandboxes that open with the disk they stopped with
 * ```typescript
 * import * as AICloudflare from "@alchemy.run/ai/Cloudflare";
 * import * as Layer from "effect/Layer";
 * import { Base } from "./Base.ts";
 *
 * export const Sandboxes = AICloudflare.Sandboxes(Base).pipe(
 *   Layer.provide(AICloudflare.SnapshotWorkspaces()),
 * );
 * ```
 *
 * @layer
 * @provides AI.Workspaces
 * @peer @alchemy.run/cloudflare
 */
export const SnapshotWorkspaces = (
  options: SnapshotWorkspacesOptions = {},
): Layer.Layer<Workspaces> =>
  nativeWorkspaces("AICloudflare.Sandboxes", {
    snapshot: options.after === undefined ? {} : { after: options.after },
  });

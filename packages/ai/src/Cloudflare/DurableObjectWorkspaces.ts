/**
 * `AI.Workspaces` in the storage of a sandbox's Durable Object.
 *
 * @module
 */
import type * as Duration from "effect/Duration";
import type * as Layer from "effect/Layer";
import { nativeWorkspaces } from "../internal/workspaces.ts";
import type { Workspaces } from "../Workspaces.ts";

/** Options of {@link DurableObjectWorkspaces}. */
export interface DurableObjectWorkspacesOptions {
  /** The directory that is kept, as an absolute path inside the container. A sandbox works in it. */
  readonly directory: string;
  /**
   * Directory names left out, wherever they are under the directory. They
   * stay on the container's disk, where a snapshot still saves them.
   * @default ["node_modules"]
   */
  readonly exclude?: ReadonlyArray<string>;
  /**
   * When the files are copied to storage. `"command"` copies what changed as
   * each command ends, before its result is returned, so a container that
   * dies loses nothing a finished command wrote. `"idle"` copies only once
   * the sandbox is idle.
   * @default "command"
   */
  readonly sync?: "command" | "idle";
  /**
   * Save the container's whole disk in a snapshot as well, for what the
   * directory leaves out (installs, build output). `true`, or how long the
   * sandbox must be idle first.
   * @default false
   */
  readonly snapshot?: boolean | { readonly after?: Duration.Input };
}

/**
 * Keep one directory of each sandbox in the SQLite storage of the Durable
 * Object that runs it. What a command changed is copied there as the
 * command ends, and copied back when the container next starts, so the
 * files outlive a new image and an expired snapshot, and can be read and
 * written while the container is stopped.
 *
 * Every command waits for one listing of the directory: about 0.1 s for
 * 1,000 files and 2 s for 10,000 on a `lite` instance. An object holds
 * 10 GB, and a file over 32 MiB is left to the snapshot. Each sandbox has a
 * Durable Object of its own, so no sandbox reads another's files.
 *
 * It fits `AICloudflare.Sandboxes` only: another platform's sandboxes
 * refuse it when they deploy.
 *
 * **Example:** Source that outlives a new image
 * ```typescript
 * import * as AICloudflare from "@alchemy.run/ai/Cloudflare";
 * import * as Layer from "effect/Layer";
 * import { Base } from "./Base.ts";
 *
 * export const Sandboxes = AICloudflare.Sandboxes(Base).pipe(
 *   Layer.provide(
 *     AICloudflare.DurableObjectWorkspaces({
 *       directory: "/workspace",
 *       exclude: ["node_modules", ".venv"],
 *     }),
 *   ),
 * );
 * ```
 *
 * **Example:** The source in storage and the rest in a snapshot
 * ```typescript
 * AICloudflare.DurableObjectWorkspaces({ directory: "/workspace", snapshot: true });
 * ```
 *
 * @layer
 * @provides AI.Workspaces
 * @peer @alchemy.run/cloudflare
 */
export const DurableObjectWorkspaces = (
  options: DurableObjectWorkspacesOptions,
): Layer.Layer<Workspaces> =>
  nativeWorkspaces(
    "AICloudflare.Sandboxes",
    {
      snapshot:
        options.snapshot === undefined || options.snapshot === false
          ? false
          : options.snapshot === true
            ? {}
            : options.snapshot,
      workspace: {
        directory: options.directory,
        ...(options.exclude === undefined ? {} : { exclude: options.exclude }),
        ...(options.sync === undefined ? {} : { sync: options.sync }),
      },
    },
    options.directory,
  );

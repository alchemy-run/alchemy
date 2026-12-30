/**
 * `AI.Workspaces` on snapshots of a Modal sandbox's disk.
 *
 * @module
 */
import type * as Layer from "effect/Layer";
import { nativeWorkspaces } from "../internal/workspaces.ts";
import type { Workspaces } from "../Workspaces.ts";

/**
 * Keep each sandbox's whole disk in a snapshot: an image Modal saves of a
 * running sandbox's file system. `suspend` saves one and ends the sandbox,
 * and the next `open` starts a sandbox from it, with every file where the
 * last one left it: the checkout, what was installed, and files outside the
 * working directory. Processes that were running do not come back.
 *
 * A snapshot is saved by `suspend`, which a harness calls when a session
 * goes idle. A sandbox Modal ends by itself, at its idle timeout or its
 * one-day limit, is not saved: the next one starts from the last snapshot,
 * or from the base image when there is none.
 *
 * Each sandbox has a disk of its own, so sessions cannot read each other's
 * files. A snapshot lasts until the sandbox is removed, through every
 * deploy. It holds the whole disk, so a session that has one keeps the
 * image it started from: a new base image reaches new sessions only.
 *
 * Only `AIModal.Sandboxes` keeps these: every other `Sandboxes` Layer
 * refuses them when it deploys. A sandbox's snapshot is found by a tag on
 * the image, `<app id>-<key>`, in the App's environment.
 *
 * **Example:** Sandboxes that keep their whole disk
 * ```typescript
 * import * as AIModal from "@alchemy.run/ai/Modal";
 * import * as Modal from "@alchemy.run/modal";
 * import * as Effect from "effect/Effect";
 * import * as Layer from "effect/Layer";
 *
 * const Base = Effect.gen(function* () {
 *   const app = yield* Modal.App("App", {});
 *   return yield* Modal.Image("Base", { app, image: "node:22-bookworm" });
 * });
 *
 * export const Sandboxes = AIModal.Sandboxes(Base).pipe(
 *   Layer.provide(AIModal.SnapshotWorkspaces()),
 * );
 * ```
 *
 * @layer
 * @provides AI.Workspaces
 * @peer @alchemy.run/modal
 */
export const SnapshotWorkspaces = (): Layer.Layer<Workspaces> =>
  nativeWorkspaces("AIModal.Sandboxes", {});

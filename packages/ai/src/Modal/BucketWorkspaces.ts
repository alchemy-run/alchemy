/**
 * `AI.Workspaces` on a cloud bucket Modal mounts.
 *
 * @module
 */
import * as Modal from "@alchemy.run/modal";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { workspacesFromMount } from "../internal/workspaces.ts";
import type { Workspaces } from "../Workspaces.ts";

/** Options of {@link BucketWorkspaces}: Modal's cloud bucket mount fields. */
export interface BucketWorkspacesOptions<E = never, R = never> extends Omit<
  Modal.BucketMountOptions,
  "path" | "readOnly"
> {
  /**
   * Where the bucket is mounted in each sandbox. A sandbox works in
   * `<path>/<key>`.
   * @default "/mnt/workspaces"
   */
  readonly path?: string;
  /**
   * A `Modal.Secret` holding the bucket's keys (`AWS_ACCESS_KEY_ID` and
   * `AWS_SECRET_ACCESS_KEY`, or GCS HMAC keys). Leave it out with
   * `oidcAuthRoleArn`.
   */
  readonly secret?: Effect.Effect<Modal.Secret, E, R>;
}

/**
 * Keep each sandbox's files in a bucket of another cloud (AWS S3,
 * Cloudflare R2, GCS), which Modal mounts as a directory. The files last as
 * long as the bucket does, so a session finds them again in the next
 * sandbox, after every deploy and every new image, and anything else that
 * reads the bucket sees them as objects.
 *
 * A bucket is not a file system. A file is written once, from start to
 * end: nothing can append to it, edit it in place or rename it, so `git`
 * and package installs fail there. Use it for files written whole, such as
 * reports and uploads, and `AIModal.VolumeWorkspaces` for a checkout.
 *
 * Modal mounts a bucket when it creates a sandbox, so `AIModal.Sandboxes`
 * creates each one with the bucket at `path`. No other `Sandboxes` Layer
 * can: it refuses these workspaces when it deploys. Modal reads the bucket
 * with the keys in `secret`, which never enter the sandbox.
 *
 * A Modal sandbox has no pause and lives a day at most. With these
 * workspaces `suspend` ends the sandbox, and the next `open` starts a new
 * one on the same files.
 *
 * Every sandbox mounts the same bucket and works under a prefix of its
 * own, `<path>/<key>`. Nothing stops a command from reading another
 * sandbox's prefix, so keep one tenant's sandboxes on one bucket.
 *
 * **Example:** Workspaces in a Cloudflare R2 bucket
 * ```typescript
 * import * as AIModal from "@alchemy.run/ai/Modal";
 * import * as Cloudflare from "@alchemy.run/cloudflare";
 * import * as Modal from "@alchemy.run/modal";
 * import * as Effect from "effect/Effect";
 * import * as Layer from "effect/Layer";
 * import { Keys } from "./Keys.ts";
 *
 * const Base = Effect.gen(function* () {
 *   const app = yield* Modal.App("App", {});
 *   return yield* Modal.Image("Base", { app, image: "node:22-bookworm" });
 * });
 * const Files = Cloudflare.R2.Bucket("Workspaces", {});
 *
 * export const Sandboxes = AIModal.Sandboxes(Base).pipe(
 *   // Keys: a Modal.Secret with the bucket's AWS_ACCESS_KEY_ID and AWS_SECRET_ACCESS_KEY
 *   Layer.provide(AIModal.BucketWorkspaces(Files, { secret: Keys })),
 * );
 * ```
 *
 * @layer
 * @provides AI.Workspaces
 * @peer @alchemy.run/modal
 */
export const BucketWorkspaces = <E = never, R = never, E2 = never, R2 = never>(
  bucket: string | Effect.Effect<Modal.BucketResource, E, R>,
  options: BucketWorkspacesOptions<E2, R2> = {},
): Layer.Layer<Workspaces, never, R | R2> =>
  workspacesFromMount(
    Effect.gen(function* () {
      const { path, secret, ...rest } = options;
      return yield* Modal.MountBucket(typeof bucket === "string" ? bucket : yield* bucket, {
        ...rest,
        path: path ?? "/mnt/workspaces",
        secret: secret === undefined ? undefined : yield* secret,
      });
    }),
    "AIModal.Sandboxes",
  ).pipe(Layer.provide(Modal.MountBucketLive));

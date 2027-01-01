/**
 * `AI.Workspaces` on an S3 bucket.
 *
 * @module
 */
import * as S3 from "@alchemy.run/aws/S3";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { workspacesFromMount } from "../internal/workspaces.ts";
import type { Workspaces } from "../Workspaces.ts";
import { DEFAULT_WORKSPACES_PATH } from "./internal/workspaces.ts";
import type { WorkspacesOptions } from "./WorkspacesOptions.ts";

/**
 * Keep each session's files in an S3 bucket, under a prefix of the
 * session's own: AgentCore mounts `<prefix>{runtimeSessionId}/` in each
 * session's microVM, so a session sees only its own files, and they last
 * until you delete them.
 *
 * A bucket is not a disk. A file can be written whole, replaced and
 * deleted, but not edited in place, appended to or renamed, so git and
 * package managers fail on it. Use it for what a session produces (reports,
 * artifacts), and {@link EfsWorkspaces} for a working tree.
 *
 * **Example:** A folder in a bucket for each session
 * ```typescript
 * import * as AI from "@alchemy.run/ai";
 * import * as AIAWS from "@alchemy.run/ai/AWS";
 * import * as AWS from "@alchemy.run/aws";
 * import * as Layer from "effect/Layer";
 *
 * const Outputs = AWS.S3.Bucket("Outputs", {});
 *
 * export const Sandboxes = AI.LocalSandboxes().pipe(
 *   Layer.provide(AIAWS.BucketWorkspaces(Outputs)),
 * );
 * ```
 *
 * @layer
 * @provides AI.Workspaces
 * @peer @alchemy.run/aws
 */
export const BucketWorkspaces = <E, R>(
  bucket: Effect.Effect<S3.Bucket, E, R>,
  options: WorkspacesOptions & {
    /**
     * The key prefix sessions' folders are under.
     * @default "workspaces/"
     */
    readonly prefix?: string;
  } = {},
): Layer.Layer<Workspaces, never, R> =>
  bucket.pipe(
    Effect.flatMap((target) =>
      S3.MountBucket(target, {
        path: options.path ?? DEFAULT_WORKSPACES_PATH,
        prefix: `${options.prefix ?? "workspaces/"}{runtimeSessionId}/`,
      }),
    ),
    workspacesFromMount,
    Layer.provide(S3.MountBucketLive),
  );

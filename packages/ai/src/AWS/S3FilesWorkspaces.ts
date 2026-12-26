/**
 * `AI.Workspaces` on Amazon S3 Files.
 *
 * @module
 */
import * as S3Files from "@alchemy.run/aws/S3Files";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { workspacesFromMount } from "../internal/workspaces.ts";
import type { Workspaces } from "../Workspaces.ts";
import { DEFAULT_WORKSPACES_PATH } from "./internal/workspaces.ts";
import type { WorkspacesOptions } from "./WorkspacesOptions.ts";

/**
 * Keep each session's files on Amazon S3 Files: a POSIX file system whose
 * files are also objects in its bucket, so what a session wrote can be
 * read with the S3 API too. It lasts until you delete it.
 *
 * It mounts the access point on the AgentCore Runtime the sandboxes run on
 * (the one the program deploys to under `AI.LocalSandboxes`, the one they
 * start from under `AIAWS.AgentCoreSandboxes`) and grants its role the mount. A runtime in `PUBLIC`
 * network mode mounts it through the regional endpoint, with no VPC and no
 * mount target; that mode is in Preview.
 *
 * Every session works in a directory of its own, `<path>/<key>`, on the
 * same file system. Nothing stops a command from reading another
 * session's directory, so keep one tenant's sessions on one file system.
 *
 * **Example:** Workspaces whose files are objects too
 * ```typescript
 * import * as AI from "@alchemy.run/ai";
 * import * as AIAWS from "@alchemy.run/ai/AWS";
 * import * as Layer from "effect/Layer";
 * import { Root } from "./Files.ts"; // an AWS.S3Files.AccessPoint
 *
 * export const Sandboxes = AI.LocalSandboxes().pipe(
 *   Layer.provide(AIAWS.S3FilesWorkspaces(Root)),
 * );
 * ```
 *
 * @layer
 * @provides AI.Workspaces
 * @peer @alchemy.run/aws
 */
export const S3FilesWorkspaces = <E, R>(
  accessPoint: Effect.Effect<S3Files.AccessPoint, E, R>,
  options: WorkspacesOptions = {},
): Layer.Layer<Workspaces, never, R> =>
  accessPoint.pipe(
    Effect.flatMap((target) =>
      S3Files.Mount(target, { path: options.path ?? DEFAULT_WORKSPACES_PATH }),
    ),
    workspacesFromMount,
    Layer.provide(S3Files.MountLive),
  );

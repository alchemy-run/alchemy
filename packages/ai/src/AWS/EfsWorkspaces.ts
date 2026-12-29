/**
 * `AI.Workspaces` on Amazon EFS.
 *
 * @module
 */
import * as EFS from "@alchemy.run/aws/EFS";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { workspacesFromMount } from "../internal/workspaces.ts";
import type { Workspaces } from "../Workspaces.ts";
import { DEFAULT_WORKSPACES_PATH } from "./internal/workspaces.ts";
import type { WorkspacesOptions } from "./WorkspacesOptions.ts";

/**
 * Keep each session's files on Amazon EFS: a POSIX file system that lasts
 * until you delete it, so a session finds its checkout, its installs and
 * its transcript again after its machine stops and after every deploy.
 *
 * It mounts the access point where the sandboxes run and grants that
 * host's role the mount: the AgentCore Runtime, Lambda Function or ECS Task
 * the program deploys to under `AI.LocalSandboxes`, the Runtime the
 * sandboxes start from under `AIAWS.AgentCoreSandboxes`. On AgentCore, a runtime in `PUBLIC` network mode
 * mounts it through EFS's regional endpoint, so it needs no VPC and no
 * mount target; that mode is in Preview. Lambda and ECS reach it through a
 * mount target in their VPC.
 *
 * Every session mounts the same file system and works in a directory of
 * its own, `<path>/<key>`. Nothing stops a command from reading another
 * session's directory, so keep one tenant's sessions on one file system.
 * Every file operation through the access point runs as its POSIX user,
 * whoever the program runs as, so give it a user of its own (`1000`):
 * root on EFS needs `ClientRootAccess`, which the mount doesn't grant.
 * EFS bills for the storage used.
 *
 * **Example:** Workspaces that outlive deploys
 * ```typescript
 * import * as AI from "@alchemy.run/ai";
 * import * as AIAWS from "@alchemy.run/ai/AWS";
 * import * as AWS from "@alchemy.run/aws";
 * import * as Effect from "effect/Effect";
 * import * as Layer from "effect/Layer";
 *
 * const Root = Effect.gen(function* () {
 *   const fileSystem = yield* AWS.EFS.FileSystem("Workspaces", {});
 *   return yield* AWS.EFS.AccessPoint("Root", {
 *     fileSystemId: fileSystem.fileSystemId,
 *     posixUser: { uid: 1000, gid: 1000 },
 *     rootDirectory: {
 *       path: "/workspaces",
 *       creationInfo: { ownerUid: 1000, ownerGid: 1000, permissions: "755" },
 *     },
 *   });
 * });
 *
 * export const Sandboxes = AI.LocalSandboxes().pipe(
 *   Layer.provide(AIAWS.EfsWorkspaces(Root)),
 * );
 * ```
 *
 * @layer
 * @provides AI.Workspaces
 * @peer @alchemy.run/aws
 */
export const EfsWorkspaces = <E, R>(
  accessPoint: Effect.Effect<EFS.AccessPoint, E, R>,
  options: WorkspacesOptions = {},
): Layer.Layer<Workspaces, never, R> =>
  accessPoint.pipe(
    Effect.flatMap((target) =>
      EFS.Mount(target, { path: options.path ?? DEFAULT_WORKSPACES_PATH }),
    ),
    workspacesFromMount,
    Layer.provide(EFS.MountLive),
  );

/**
 * `AI.Workspaces` on AWS: where each session's sandbox keeps its files.
 *
 * @module
 */
import * as AgentCore from "@alchemy.run/aws/BedrockAgentCore";
import * as EFS from "@alchemy.run/aws/EFS";
import * as S3 from "@alchemy.run/aws/S3";
import * as S3Files from "@alchemy.run/aws/S3Files";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { DirectoryWorkspaces, Workspaces } from "../Workspaces.ts";

/** Options of the AWS workspaces Layers. */
export interface WorkspacesOptions {
  /**
   * Where the file system is mounted. Each sandbox works in a directory of
   * its own under it. On AgentCore and Lambda it must be under `/mnt/`.
   * @default "/mnt/workspaces"
   */
  readonly path?: string;
}

const DEFAULT_PATH = "/mnt/workspaces";

const mounted = <E, R>(mount: Effect.Effect<{ readonly path: string }, E, R>) =>
  Layer.unwrap(Effect.map(mount, ({ path }) => DirectoryWorkspaces(path)));

/**
 * Keep each session's files on AgentCore's session storage (in Preview): a
 * disk of the session's own, which nothing else sees. It keeps the files
 * while the session's microVM stops and resumes, and AgentCore resets it on
 * every new runtime version, so a deploy that changes the program, its
 * bindings or the runtime's settings starts every session's disk empty. It
 * is reset too after 14 days without a call.
 *
 * Use it for scratch that is cheap to rebuild. For files that outlive a
 * deploy, use {@link EfsWorkspaces}.
 *
 * **Example:** A disk for each session
 * ```typescript
 * import * as AI from "@alchemy.run/ai";
 * import * as AIAWS from "@alchemy.run/ai/AWS";
 * import * as Layer from "effect/Layer";
 *
 * export const Sandboxes = AI.LocalSandboxes().pipe(
 *   Layer.provide(AIAWS.AgentCoreWorkspaces()),
 * );
 * ```
 *
 * @layer
 * @provides AI.Workspaces
 * @peer @alchemy.run/aws
 */
export const AgentCoreWorkspaces = (options: WorkspacesOptions = {}): Layer.Layer<Workspaces> =>
  mounted(AgentCore.MountSessionStorage({ path: options.path ?? DEFAULT_PATH })).pipe(
    Layer.provide(AgentCore.MountSessionStorageLive),
  );

/**
 * Keep each session's files on Amazon EFS: a POSIX file system that lasts
 * until you delete it, so a session finds its checkout, its installs and
 * its transcript again after its machine stops and after every deploy.
 *
 * It mounts the access point on the host the program deploys to (an
 * AgentCore Runtime, a Lambda Function or an ECS Task) and grants the
 * host's role the mount. On AgentCore, a runtime in `PUBLIC` network mode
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
): Layer.Layer<Workspaces, E, R> =>
  mounted(
    Effect.flatMap(accessPoint, (target) =>
      EFS.Mount(target, { path: options.path ?? DEFAULT_PATH }),
    ),
  ).pipe(Layer.provide(EFS.MountLive));

/**
 * Keep each session's files on Amazon S3 Files: a POSIX file system whose
 * files are also objects in its bucket, so what a session wrote can be
 * read with the S3 API too. It lasts until you delete it.
 *
 * It mounts the access point on the AgentCore Runtime the program deploys
 * to and grants the runtime's role the mount. A runtime in `PUBLIC`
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
): Layer.Layer<Workspaces, E, R> =>
  mounted(
    Effect.flatMap(accessPoint, (target) =>
      S3Files.Mount(target, { path: options.path ?? DEFAULT_PATH }),
    ),
  ).pipe(Layer.provide(S3Files.MountLive));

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
): Layer.Layer<Workspaces, E, R> =>
  mounted(
    Effect.flatMap(bucket, (target) =>
      S3.MountBucket(target, {
        path: options.path ?? DEFAULT_PATH,
        prefix: `${options.prefix ?? "workspaces/"}{runtimeSessionId}/`,
      }),
    ),
  ).pipe(Layer.provide(S3.MountBucketLive));

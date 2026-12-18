/**
 * Where a session's sandbox keeps its files.
 *
 * @module
 */
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

/**
 * Where each session's sandbox works: the directory that holds its files
 * (a checkout, its installs, and what a harness like Claude Code writes
 * there, its transcript included). Put it on a file system that outlives
 * the machine, and a session finds its files again on the next machine,
 * after a restart or a deploy.
 *
 * A `Sandboxes` Layer that is given one works in `directory(key)` for the
 * sandbox `key`. Without one, a sandbox works on its own disk, and its
 * files live as long as that disk does.
 *
 * A platform's Layer (`AIAWS.EfsWorkspaces`, `AIAWS.AgentCoreWorkspaces`)
 * mounts the file system on the host the program deploys to, and says
 * where it is.
 */
export class Workspaces extends Context.Service<
  Workspaces,
  {
    /** The directory the sandbox `key` works in. */
    readonly directory: (key: string) => string;
  }
>()("AI.Workspaces") {}

/**
 * Workspaces in `root`, one directory per sandbox key. Use it where `root`
 * is already a disk that lasts (a volume the host mounts by itself); a
 * platform's Layer uses it once it has mounted one.
 *
 * @layer
 * @provides AI.Workspaces
 */
export const DirectoryWorkspaces = (root: string): Layer.Layer<Workspaces> =>
  Layer.succeed(Workspaces, {
    directory: (key) => `${root.replace(/\/+$/, "")}/${key}`,
  });

/**
 * Workspaces under a file system a mount binding (`AWS.EFS.Mount`,
 * `AWS.S3Files.Mount`, …) mounts on the host, one directory per sandbox key.
 *
 * @layer
 * @provides AI.Workspaces
 */
export const MountedWorkspaces = <E, R>(
  mount: Effect.Effect<{ readonly path: string }, E, R>,
): Layer.Layer<Workspaces, E, R> =>
  Layer.unwrap(Effect.map(mount, ({ path }) => DirectoryWorkspaces(path)));

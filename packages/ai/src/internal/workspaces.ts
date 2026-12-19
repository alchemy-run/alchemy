/**
 * What a platform's `Sandboxes` and workspaces Layers are built from. Not
 * part of the package's API: a user picks a `Sandboxes` Layer and a
 * workspaces Layer, and never calls these.
 *
 * @module
 */
import * as Binding from "alchemy/Binding";
import type { ResourceLike } from "alchemy/Resource";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import { shellQuote } from "alchemy/Util/shell";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import type { SandboxHandle } from "../Sandbox.ts";
import { Workspaces, type Workspace, type WorkspaceMount } from "../Workspaces.ts";

const under = (root: string) => {
  const base = root.replace(/\/+$/, "");
  return (key: string) => Effect.succeed({ directory: `${base}/${key}` });
};

/**
 * Workspaces on a file system a mount binding puts in the sandbox
 * (`AWS.EFS.Mount`, `AWS.S3Files.Mount`, …), one directory per sandbox key.
 * `mount` runs as the host of the sandboxes, so the binding attaches there.
 * A platform's workspaces Layer is this, over its own binding.
 */
export const workspacesFromMount = <E, R>(
  mount: Effect.Effect<{ readonly path: string }, E, R>,
): Layer.Layer<Workspaces, never, R> =>
  Layer.effect(
    Workspaces,
    Effect.map(Effect.context<R>(), (context) => ({
      // What fails here is a declaration that failed: the deploy's to report.
      mount: Effect.map(Effect.orDie(Effect.provideContext(mount, context)), ({ path }) => ({
        lasting: true,
        open: under(path),
      })),
    })),
  );

/**
 * For a `Sandboxes` Layer: mount the workspaces it was given where its
 * sandboxes run. `host` is the resource they start from (a Runtime, a Task,
 * a template); leave it out when the sandbox is the machine the program
 * runs on. Call it once, as the Layer is built.
 */
export const mountWorkspaces = (
  host?: ResourceLike,
): Effect.Effect<WorkspaceMount, never, Workspaces> =>
  Effect.flatMap(Workspaces, (workspaces) =>
    host === undefined ? workspaces.mount : workspaces.mount.pipe(Binding.withHost(host)),
  );

/** What a `Sandboxes` Layer's platform does with a workspace's `mounts`. */
export interface WorkspaceUse {
  /** The platform's name, for what it refuses. */
  readonly platform: string;
  /**
   * Whether the platform takes mounts when it creates a sandbox. A Layer
   * that says so passes `workspace.mounts` to its `create` itself.
   * @default false
   */
  readonly mounts?: boolean;
}

const refused = (use: WorkspaceUse, workspace: Workspace): Effect.Effect<void> =>
  use.mounts === true || (workspace.mounts?.length ?? 0) === 0
    ? Effect.void
    : Effect.die(
        new WorkspaceUnsupported({
          message: `${use.platform} sandboxes take no mounts when they are created: provide a workspaces Layer that mounts on what they start from, or AI.EphemeralWorkspaces.`,
        }),
      );

/**
 * For a `Sandboxes` Layer's `open`: `sandbox`, working in the workspace of
 * `key`. Its commands start in the workspace's directory, which is made
 * first, and a relative path names a file there.
 */
export const openWorkspace = (
  workspaces: WorkspaceMount,
  key: string,
  sandbox: SandboxHandle,
  use: WorkspaceUse,
): Effect.Effect<SandboxHandle, unknown, RuntimeContext> =>
  Effect.gen(function* () {
    const workspace = yield* workspaces.open(key);
    yield* refused(use, workspace);
    const directory = workspace.directory;
    if (directory === undefined) return sandbox;
    const at = (path: string) => (path.startsWith("/") ? path : `${directory}/${path}`);
    const files = sandbox.files;
    yield* sandbox.exec(`mkdir -p ${shellQuote(directory)}`, { cwd: "/" });
    return {
      exec: (command, options) => sandbox.exec(command, { cwd: directory, ...options }),
      start: (command, options) => sandbox.start(command, { cwd: directory, ...options }),
      ...(files === undefined
        ? {}
        : {
            files: {
              read: (path) => files.read(at(path)),
              write: (path, data) => files.write(at(path), data),
            },
          }),
    } satisfies SandboxHandle;
  });

/**
 * For a `Sandboxes` Layer's `remove`, before it deletes the sandbox: delete
 * the workspace of `key` when it would outlive the sandbox. `sandbox` opens
 * the sandbox the command runs in.
 */
export const removeWorkspace = (
  workspaces: WorkspaceMount,
  key: string,
  sandbox: Effect.Effect<SandboxHandle, unknown, RuntimeContext>,
): Effect.Effect<void, unknown, RuntimeContext> =>
  Effect.gen(function* () {
    if (!workspaces.lasting) return;
    const { directory } = yield* workspaces.open(key);
    if (directory === undefined) return;
    yield* (yield* sandbox).exec(`rm -rf ${shellQuote(directory)}`, { cwd: "/" });
  });

/** A workspaces Layer was provided to sandboxes it cannot serve. */
export class WorkspaceUnsupported extends Data.TaggedError("AI.WorkspaceUnsupported")<{
  readonly message: string;
}> {}

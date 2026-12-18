/**
 * Where a session's sandbox keeps its files.
 *
 * @module
 */
import * as Binding from "alchemy/Binding";
import type { ResourceLike } from "alchemy/Resource";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import { shellQuote } from "alchemy/Util/shell";
import * as Context from "effect/Context";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import type { SandboxHandle } from "./Sandbox.ts";

/** Where one sandbox works. */
export interface Workspace {
  /**
   * The directory the sandbox works in, as a path inside the sandbox.
   * `undefined` is the directory the platform starts its commands in.
   */
  readonly directory: string | undefined;
  /**
   * What the sandbox is created with, on a platform that mounts storage
   * when it creates a sandbox rather than on what the sandbox starts from:
   * entries of its `create({ mounts })`, such as the reference
   * `Daytona.MountVolume` or `Modal.MountVolume` returns. A `Sandboxes`
   * Layer of another platform refuses them.
   */
  readonly mounts?: ReadonlyArray<unknown>;
}

/** Workspaces, mounted where a `Sandboxes` Layer's sandboxes run. */
export interface WorkspaceMount {
  /**
   * Whether a workspace outlives its sandbox. When it does, a `Sandboxes`
   * Layer may stop an idle sandbox without losing its files, and deletes
   * the workspace when the sandbox is removed.
   */
  readonly lasting: boolean;
  /** The workspace of the sandbox `key`. Called each time the sandbox opens. */
  readonly open: (key: string) => Effect.Effect<Workspace, unknown, RuntimeContext>;
}

/**
 * Where each session's sandbox works: the directory that holds its files
 * (a checkout, its installs, and what a harness like Claude Code writes
 * there, its transcript included). Put it on storage that outlives the
 * sandbox, and a session finds its files again in the next one, after a
 * restart or a deploy.
 *
 * Every `Sandboxes` Layer needs one, and any one fits any of them: the two
 * are chosen apart, like a binding and the runtime it is provided on.
 * `AI.EphemeralWorkspaces` keeps the files on the sandbox's own disk. A
 * platform's Layer (`AIAWS.EfsWorkspaces`) puts them on storage of its own.
 *
 * A workspaces Layer does not mount anything where it is provided. It says
 * how to, in `mount`, and the `Sandboxes` Layer runs that as the host of its
 * sandboxes (`mountWorkspaces`): the program's own host when the sandbox is
 * the machine the program runs on, the AgentCore Runtime, ECS Task or
 * template the sandboxes start from otherwise. The platform's mount binding
 * (`AWS.EFS.Mount`) then attaches to that host as it does anywhere, and
 * refuses a host it can't mount on.
 */
export class Workspaces extends Context.Service<
  Workspaces,
  {
    /**
     * Mount the workspaces on the host that runs the sandboxes
     * (`Binding.Host`), and say where each sandbox works.
     */
    readonly mount: Effect.Effect<WorkspaceMount>;
  }
>()("AI.Workspaces") {}

const under = (root: string) => {
  const base = root.replace(/\/+$/, "");
  return (key: string) => Effect.succeed({ directory: `${base}/${key}` });
};

/**
 * Keep each sandbox's files on the sandbox's own disk, in the directory its
 * platform starts commands in. They last as long as the sandbox does.
 *
 * **Example:** Sandboxes that keep nothing
 * ```typescript
 * import * as AI from "@alchemy.run/ai";
 * import * as AIE2B from "@alchemy.run/ai/E2B";
 * import * as E2B from "@alchemy.run/e2b";
 * import * as Layer from "effect/Layer";
 *
 * const Base = E2B.Template("Base", { image: "node:22-bookworm" });
 *
 * export const Sandboxes = AIE2B.Sandboxes(Base).pipe(Layer.provide(AI.EphemeralWorkspaces));
 * ```
 *
 * @layer
 * @provides AI.Workspaces
 */
export const EphemeralWorkspaces: Layer.Layer<Workspaces> = Layer.succeed(Workspaces, {
  mount: Effect.succeed({
    lasting: false,
    open: () => Effect.succeed({ directory: undefined }),
  }),
});

/**
 * Workspaces in `root`, one directory per sandbox key. Nothing is mounted:
 * use it where `root` is already there in the sandbox, such as a volume its
 * image or its host mounts by itself.
 *
 * @layer
 * @provides AI.Workspaces
 */
export const DirectoryWorkspaces = (
  root: string,
  options: {
    /**
     * Whether `root` outlives the sandbox.
     * @default true
     */
    readonly lasting?: boolean;
  } = {},
): Layer.Layer<Workspaces> =>
  Layer.succeed(Workspaces, {
    mount: Effect.succeed({ lasting: options.lasting ?? true, open: under(root) }),
  });

/**
 * Workspaces on a file system a mount binding puts in the sandbox
 * (`AWS.EFS.Mount`, `AWS.S3Files.Mount`, …), one directory per sandbox key.
 * `mount` runs as the host of the sandboxes, so the binding attaches there.
 * A platform's workspaces Layer is this, over its own binding:
 *
 * ```typescript
 * export const EfsWorkspaces = (accessPoint: AWS.EFS.AccessPoint) =>
 *   AI.MountedWorkspaces(AWS.EFS.Mount(accessPoint, { path: "/mnt/workspaces" })).pipe(
 *     Layer.provide(AWS.EFS.MountLive),
 *   );
 * ```
 *
 * @layer
 * @provides AI.Workspaces
 */
export const MountedWorkspaces = <E, R>(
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

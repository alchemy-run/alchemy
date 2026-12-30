/**
 * Where a session's sandbox keeps its files.
 *
 * @module
 */
import type { RuntimeContext } from "alchemy/RuntimeContext";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

/** Where one sandbox works. */
export interface Workspace {
  /**
   * The directory the sandbox works in, as a path inside the sandbox.
   * `undefined` is the directory the platform starts its commands in.
   */
  readonly directory: string | undefined;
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
  /**
   * Set when the files are kept by one platform's own sandboxes rather than
   * by a mount: a snapshot of the sandbox's disk, a store beside it. Only
   * that platform's `Sandboxes` Layer reads `options`, and every other one
   * refuses the workspaces when it is built.
   */
  readonly native?: { readonly platform: string; readonly options: unknown };
  /**
   * Set on a platform that mounts storage when it creates a sandbox rather
   * than on what the sandbox starts from: the entries of its
   * `create({ mounts })`, such as the reference `Daytona.MountVolume` or
   * `Modal.MountVolume` returns. That platform's `Sandboxes` Layer creates
   * every sandbox with them, and every other one refuses the workspaces
   * when it is built.
   */
  readonly mounts?: { readonly platform: string; readonly entries: ReadonlyArray<unknown> };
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
 * sandboxes: the program's own host when the sandbox is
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

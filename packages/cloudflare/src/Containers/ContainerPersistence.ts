import { Callbacks } from "alchemy/Callback";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import type { FileEntry, Files } from "alchemy/Sandbox";
import { pullWorkspace, pushWorkspace, type WorkspaceStore } from "alchemy/SandboxWorkspace";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import type * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import type { DurableObjectState } from "../Workers/DurableObjectState.ts";
import { ContainerError, type ContainerStartupOptions } from "./Container.ts";
import type {
  ContainerClient,
  ContainerExecOptions,
  ContainerProcess,
  ContainerSnapshot,
  ContainerStartError,
} from "./ContainerClient.ts";
import { containerTransport, makeWorkspaceStore } from "./ContainerWorkspace.ts";

/** What a container starts with, apart from the image or snapshot it starts from. */
export type PersistentContainerStartOptions = Omit<
  ContainerStartupOptions,
  "image" | "containerSnapshot" | "directorySnapshots"
>;

/** A directory kept in the Durable Object's SQLite storage. */
export interface ContainerWorkspaceOptions {
  /** The directory, as an absolute path inside the container. */
  readonly directory: string;
  /**
   * Directory names left out, wherever they are under the directory. They
   * stay on the container's disk, where a snapshot still saves them.
   * @default ["node_modules"]
   */
  readonly exclude?: ReadonlyArray<string>;
  /**
   * Leave out what git ignores, in every repository under the directory.
   * Those files stay on the container's disk, where a snapshot still saves
   * them. It needs `git` in the image; without it every file is kept.
   * @default true
   */
  readonly gitignore?: boolean;
  /**
   * When the container's files are copied to storage. `"command"` copies
   * what changed as each command ends, before its result is returned, so a
   * container that dies loses nothing a finished command wrote. Each command
   * then waits for one listing of the directory. `"idle"` copies only once
   * the container is idle, with its snapshot.
   * @default "command"
   */
  readonly sync?: "command" | "idle";
}

/** Options for {@link ContainerClient.snapshots}. */
export interface ContainerSnapshotsOptions {
  /**
   * How long the container must be idle (no command running) before it is
   * saved. A command in that time restarts the wait.
   * @default "10 seconds"
   */
  readonly after?: Duration.Input;
  /**
   * Whether the whole writable filesystem is saved in a snapshot. A snapshot
   * restores only onto the image it was taken on, and expires 30 days after
   * it was last restored. `false` is for a container that keeps only its
   * `workspace`.
   * @default true
   */
  readonly snapshot?: boolean;
  /**
   * Keep one directory's files in the Durable Object's SQLite storage as
   * well. They are copied out as each command ends and back in when it
   * starts, so they outlive a change of image and an expired snapshot, and
   * `files` reads and writes them while the container is stopped, without
   * starting it. A file over 32 MiB is left to the snapshot.
   * @default undefined (no workspace)
   */
  readonly workspace?: ContainerWorkspaceOptions;
  /**
   * What each start of the container is given.
   * @default { entrypoint: ["sleep", "infinity"] }
   */
  readonly start?: PersistentContainerStartOptions;
  /**
   * Runs before each start of the container. Register its outbound
   * intercepts here: they last until the container stops, and an HTTPS
   * intercept registered before the start puts Cloudflare's CA file in the
   * container.
   * @default undefined (nothing runs)
   */
  readonly beforeStart?: Effect.Effect<void, ContainerError, RuntimeContext>;
  /**
   * How long the container keeps running after the Durable Object goes idle.
   * @default "10 minutes"
   */
  readonly idleTimeout?: Duration.Input;
}

/**
 * A container whose files are saved once it has been idle, and restored the
 * next time it starts. What {@link ContainerClient.snapshots} returns.
 */
export interface PersistentContainer {
  /**
   * Start the container unless it is running: from its last snapshot when
   * there is one, from its image otherwise.
   */
  readonly start: Effect.Effect<void, ContainerStartError, RuntimeContext>;
  /**
   * Run a command, starting the container first. A command that arrives
   * while a snapshot is being taken starts once it is done. The process is
   * killed when its scope closes.
   */
  exec(
    cmd: string[],
    options?: ContainerExecOptions,
  ): Effect.Effect<ContainerProcess, ContainerStartError, RuntimeContext | Scope.Scope>;
  /**
   * The container's files. A path inside `workspace` is read and written in
   * the Durable Object's storage while the container is stopped. Any other
   * path starts the container.
   */
  readonly files: Files<ContainerStartError>;
  /**
   * Save the container now, once no command is running. Does nothing when
   * the container is stopped.
   */
  readonly save: Effect.Effect<void, ContainerError, RuntimeContext>;
  /** Save the container, then stop it. The next start restores it. */
  readonly suspend: Effect.Effect<void, ContainerError, RuntimeContext>;
  /** Stop the container and forget what was saved. The next start is from the image. */
  readonly reset: Effect.Effect<void, ContainerError, RuntimeContext>;
}

/** What was saved, kept in the Durable Object's storage. */
interface Saved {
  readonly snapshot: ContainerSnapshot;
  readonly image: string;
}

const SLEEP_FOREVER = ["sleep", "infinity"];

/** The name of the callback that saves an idle container. */
const CALLBACK = "alchemy:container-snapshot";

const decoder = new TextDecoder();
const encoder = new TextEncoder();

const fileError = (operation: string, path: string, exitCode: number, stderr: ArrayBuffer) =>
  new ContainerError({
    message: `${operation} ${path}: ${decoder.decode(stderr).trim() || `exited ${exitCode}`}`,
  });

const TYPES: Record<string, FileEntry["type"]> = {
  "regular file": "file",
  "regular empty file": "file",
  directory: "directory",
  "symbolic link": "symlink",
};

/**
 * @internal What `container.snapshots(options)` builds. One per Container
 * per Durable Object instance: the running count and the snapshot lock are
 * the instance's.
 */
export const makeContainerSnapshots = Effect.fnUntraced(function* (
  id: string,
  client: Omit<ContainerClient, "snapshots">,
  state: DurableObjectState["Service"],
  options: ContainerSnapshotsOptions = {},
) {
  const after = options.after ?? "10 seconds";
  const idleTimeout = Duration.toMillis(
    Duration.fromInputUnsafe(options.idleTimeout ?? "10 minutes"),
  );
  const startOptions: PersistentContainerStartOptions = {
    entrypoint: SLEEP_FOREVER,
    ...options.start,
  };
  const key = `alchemy:container-snapshot:${id}`;
  /** Set while the stored workspace holds what the container does not. */
  const pendingKey = `alchemy:container-workspace-pending:${id}`;
  const workspace = options.workspace;
  const root = workspace?.directory.replace(/\/+$/, "");
  const selection = {
    exclude: workspace?.exclude ?? ["node_modules"],
    gitignore: workspace?.gitignore ?? true,
  };
  let cachedStore: WorkspaceStore | undefined;
  /** Made on first use: the instance's SQLite exists only at runtime. */
  const store = () => (cachedStore ??= makeWorkspaceStore(state.storage.sql.raw, id));
  /** A path's place in the workspace, when it is inside it. */
  const inWorkspace = (path: string) =>
    root !== undefined && path.startsWith(`${root}/`) ? path.slice(root.length + 1) : undefined;

  /** Held by a snapshot, and by each command while it gets in: `exec` fails during a snapshot. */
  const gate = Semaphore.makeUnsafe(1);
  let running = 0;
  /** A command ran since the last snapshot. */
  let dirty = false;
  /** Whether this instance has set the running container's idle timeout. */
  let timed = false;
  /** Commands that have ended, and how many of them the stored workspace has. */
  let ended = 0;
  let synced = 0;

  const applyIdleTimeout = Effect.suspend(() =>
    timed
      ? Effect.void
      : Effect.ignore(client.setInactivityTimeout(idleTimeout)).pipe(
          Effect.tap(() => Effect.sync(() => void (timed = true))),
        ),
  );

  const rootExec = (cmd: string[], execOptions?: ContainerExecOptions) =>
    client.exec(cmd, { user: "0:0", ...execOptions });
  /** How the workspace's copy reaches the container. */
  const transport = containerTransport(rootExec);

  const start: PersistentContainer["start"] = Effect.gen(function* () {
    if (yield* client.running) {
      // An instance that restarts while its container runs has no timeout set.
      return yield* applyIdleTimeout;
    }
    timed = false;
    const saved = options.snapshot === false ? undefined : yield* state.storage.get<Saved>(key);
    // A snapshot restores only onto the image it was taken on.
    const restored =
      saved !== undefined &&
      saved.image === (yield* Effect.orElseSucceed(client.image, () => undefined));
    if (options.beforeStart !== undefined) yield* options.beforeStart;
    yield* client.start({
      ...startOptions,
      ...(restored ? { containerSnapshot: { id: saved.snapshot.id } } : {}),
    } as ContainerStartupOptions);
    yield* applyIdleTimeout;
    if (root !== undefined) {
      // A restored snapshot already has the files, unless they were written here since.
      const pending = yield* state.storage.get<boolean>(pendingKey);
      if (!restored || pending === true) {
        yield* pushWorkspace(transport, store(), root, selection);
        yield* state.storage.delete(pendingKey);
      }
    }
  });

  /** Save the container. The caller holds the gate. */
  const take = Effect.gen(function* () {
    if (!(yield* client.running)) {
      dirty = false;
      return;
    }
    if (root !== undefined) {
      const upTo = ended;
      yield* pullWorkspace(transport, store(), root, selection);
      synced = upTo;
    }
    if (options.snapshot !== false) {
      yield* state.storage.put(key, {
        snapshot: yield* client.snapshotContainer(),
        image: yield* client.image,
      } satisfies Saved);
    }
    dirty = false;
  });

  const save = (force: boolean) =>
    gate.withPermits(1)(
      Effect.suspend(() => (running > 0 || (!dirty && !force) ? Effect.void : take)),
    );

  // With durable callbacks the wait survives an evicted instance; without,
  // it is held in memory and an evicted instance skips that snapshot.
  const callbacks = yield* Effect.serviceOption(Callbacks);
  const scheduled = Option.isSome(callbacks)
    ? yield* callbacks.value.make<null, RuntimeContext>(`${CALLBACK}:${id}`, () =>
        // The instance may be a new one, which never saw the command run.
        Effect.ignore(save(true)),
      )
    : undefined;
  /** Counts idle periods, so a wait an exec interrupted saves nothing. */
  let idle = 0;
  const scheduleSave = Effect.suspend(() => {
    if (running > 0 || !dirty) return Effect.void;
    if (scheduled !== undefined) {
      return Effect.ignore(scheduled.schedule("idle", { after, payload: null }));
    }
    const mine = ++idle;
    return state.waitUntil(
      Effect.sleep(after).pipe(
        Effect.andThen(
          Effect.suspend(() => (mine === idle ? Effect.ignore(save(false)) : Effect.void)),
        ),
      ),
    );
  });
  const cancelSave = Effect.suspend(() => {
    idle++;
    return scheduled === undefined ? Effect.void : Effect.ignore(scheduled.cancel("idle"));
  });

  /** Copy out what a command that just ended changed, unless a later copy already has. */
  const syncOut =
    root === undefined || workspace?.sync === "idle"
      ? Effect.void
      : Effect.suspend(() => {
          const mine = ++ended;
          return gate.withPermits(1)(
            Effect.gen(function* () {
              if (synced >= mine || !(yield* client.running)) return;
              const upTo = ended;
              yield* pullWorkspace(transport, store(), root, selection);
              synced = upTo;
            }),
          );
          // A copy that fails is made again by the next one.
        }).pipe(Effect.ignore);

  const execWith = (
    cmd: string[],
    execOptions: ContainerExecOptions | undefined,
    /** Whether the command may have written to the workspace. */
    writes: boolean,
  ) =>
    Effect.acquireRelease(
      gate.withPermits(1)(
        Effect.gen(function* () {
          yield* cancelSave;
          yield* start;
          const process = yield* rootExec(cmd, execOptions);
          running++;
          dirty = true;
          return process;
        }),
      ),
      () =>
        Effect.suspend(() => {
          running--;
          return writes ? Effect.andThen(syncOut, scheduleSave) : scheduleSave;
        }),
    );

  const exec: PersistentContainer["exec"] = (cmd, execOptions) => execWith(cmd, execOptions, true);

  const stop = Effect.suspend(() => {
    running = 0;
    dirty = false;
    return Effect.flatMap(client.running, (isRunning) =>
      isRunning ? client.destroy() : Effect.void,
    );
  });

  /** Run a command to completion and fail on a non-zero exit. */
  const run = (
    operation: string,
    path: string,
    cmd: string[],
    stdin?: Uint8Array,
    writes = false,
  ) =>
    Effect.gen(function* () {
      const process = yield* execWith(
        cmd,
        stdin === undefined ? undefined : { stdin: "pipe" },
        writes && inWorkspace(path) !== undefined,
      );
      const [, output] = yield* Effect.all(
        [
          stdin === undefined ? Effect.void : Stream.run(Stream.make(stdin), process.stdin!),
          process.output(),
        ],
        { concurrency: "unbounded" },
      );
      if (output.exitCode !== 0) {
        return yield* fileError(operation, path, output.exitCode, output.stderr);
      }
      return new Uint8Array(output.stdout);
    }).pipe(Effect.scoped);

  /** The stored workspace, for a path inside it while the container is stopped. */
  const stored = (path: string) =>
    Effect.map(client.running, (isRunning) => {
      const relative = inWorkspace(path);
      return isRunning || relative === undefined ? undefined : { store: store(), relative };
    });
  const missing = (operation: string, path: string) =>
    new ContainerError({ message: `${operation} ${path}: No such file or directory` });
  const pending = state.storage.put(pendingKey, true);

  const entry = (line: string, base?: string): FileEntry | undefined => {
    const [type, size, ...name] = line.split("|");
    if (type === undefined || size === undefined || name.length === 0) return undefined;
    const path = name.join("|");
    return {
      path: base === undefined ? path : `${base}/${path.replace(/^\.\//, "")}`,
      type: TYPES[type] ?? "other",
      size: Number(size),
    };
  };

  const read = (path: string) =>
    Effect.flatMap(stored(path), (at) => {
      if (at === undefined) return run("read", path, ["cat", "--", path]);
      return Effect.flatMap(at.store.read(at.relative), (bytes) =>
        bytes === undefined ? Effect.fail(missing("read", path)) : Effect.succeed(bytes),
      );
    });

  const files: PersistentContainer["files"] = {
    read,
    readText: (path) => Effect.map(read(path), (bytes) => decoder.decode(bytes)),
    write: (path, data) =>
      Effect.flatMap(stored(path), (at) => {
        const bytes = typeof data === "string" ? encoder.encode(data) : data;
        if (at === undefined) {
          return Effect.asVoid(
            run(
              "write",
              path,
              ["sh", "-c", 'mkdir -p "$(dirname "$0")" && cat > "$0"', path],
              bytes,
              true,
            ),
          );
        }
        return Effect.andThen(
          at.store.write({ path: at.relative, kind: "file", mode: 0o644 }, bytes, -1),
          pending,
        );
      }),
    list: (path) =>
      Effect.flatMap(stored(`${path.replace(/\/+$/, "")}/.`), (at) => {
        const base = path.replace(/\/+$/, "");
        if (at === undefined) {
          return Effect.map(
            run("list", path, [
              "sh",
              "-c",
              'cd "$0" && find . -mindepth 1 -maxdepth 1 -exec stat -c "%F|%s|%n" {} +',
              base,
            ]),
            (bytes) =>
              decoder
                .decode(bytes)
                .split("\n")
                .flatMap((line) => entry(line, base) ?? []),
          );
        }
        const prefix = at.relative === "." ? "" : at.relative.replace(/\/\.$/, "/");
        return Effect.map(at.store.list, (stored) => {
          const entries = new Map<string, FileEntry>();
          for (const file of stored) {
            if (!file.path.startsWith(prefix)) continue;
            const [name, ...rest] = file.path.slice(prefix.length).split("/");
            if (name === undefined || name === "") continue;
            entries.set(
              name,
              rest.length > 0
                ? { path: `${base}/${name}`, type: "directory" }
                : { path: `${base}/${name}`, type: file.kind, size: file.size },
            );
          }
          return [...entries.values()];
        });
      }),
    stat: (path) =>
      Effect.flatMap(stored(path), (at) => {
        if (at === undefined) {
          return Effect.flatMap(
            run("stat", path, ["stat", "-c", "%F|%s|%n", "--", path]),
            (bytes) => {
              const found = entry(decoder.decode(bytes).trim());
              return found === undefined
                ? Effect.fail(missing("stat", path))
                : Effect.succeed(found);
            },
          );
        }
        return Effect.gen(function* () {
          const file = yield* at.store.stat(at.relative);
          if (file !== undefined) {
            return { path, type: file.kind, size: file.size } satisfies FileEntry;
          }
          return (yield* at.store.list).some((other) => other.path.startsWith(`${at.relative}/`))
            ? ({ path, type: "directory" } satisfies FileEntry)
            : yield* missing("stat", path);
        });
      }),
    remove: (path) =>
      Effect.flatMap(stored(path), (at) => {
        if (at === undefined)
          return Effect.asVoid(run("remove", path, ["rm", "-rf", "--", path], undefined, true));
        return Effect.gen(function* () {
          for (const file of yield* at.store.list) {
            if (file.path === at.relative || file.path.startsWith(`${at.relative}/`)) {
              yield* at.store.remove(file.path, true);
            }
          }
          yield* pending;
        });
      }),
    makeDir: (path) =>
      Effect.flatMap(stored(path), (at) =>
        // The stored workspace has no empty directories: a file's parents are made with it.
        at === undefined
          ? Effect.asVoid(run("makeDir", path, ["mkdir", "-p", "--", path]))
          : Effect.void,
      ),
  };

  return {
    start,
    exec,
    files,
    save: save(true),
    suspend: Effect.andThen(cancelSave, gate.withPermits(1)(Effect.andThen(take, stop))),
    reset: Effect.andThen(
      cancelSave,
      gate.withPermits(1)(
        Effect.gen(function* () {
          yield* stop;
          yield* state.storage.delete([key, pendingKey]);
          if (root !== undefined) yield* store().clear;
        }),
      ),
    ),
  } satisfies PersistentContainer;
});

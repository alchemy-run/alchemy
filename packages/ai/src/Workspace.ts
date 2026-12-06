import type { RuntimeContext } from "alchemy/RuntimeContext";
import type * as SandboxApi from "alchemy/Sandbox";
import {
  concatBytes,
  pullWorkspace,
  pushWorkspace,
  type WorkspaceStore as Files,
  type WorkspaceTransport,
} from "alchemy/SandboxWorkspace";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Random from "effect/Random";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import { SandboxError, Sandboxes, sandboxOf, type SandboxHandle } from "./Sandbox.ts";

/** What a store keeps for one sandbox: its workspace's files, and a few values beside them. */
export interface WorkspaceStorage {
  readonly files: Files;
  readonly get: (name: string) => Effect.Effect<string | undefined, never, RuntimeContext>;
  /** `undefined` deletes the value. */
  readonly set: (
    name: string,
    value: string | undefined,
  ) => Effect.Effect<void, never, RuntimeContext>;
}

/**
 * Where `AI.Workspace` keeps each sandbox's files. A store Layer provides
 * it: `AICloudflare.DurableObjectWorkspaces` keeps them in the SQLite of
 * the Durable Object the harness runs in.
 */
export class WorkspaceStore extends Context.Service<
  WorkspaceStore,
  {
    /** The storage of the sandbox a harness names `key`. */
    readonly open: (key: string) => Effect.Effect<WorkspaceStorage, never, RuntimeContext>;
  }
>()("AI.WorkspaceStore") {}

/** Options of {@link Workspace}. */
export interface WorkspaceOptions {
  /**
   * Directory names left out, wherever they are under the directory. They
   * stay on the sandbox's disk, and are lost with it.
   * @default ["node_modules"]
   */
  readonly exclude?: ReadonlyArray<string>;
  /**
   * Leave out what git ignores, in every repository under the directory.
   * Those files stay on the sandbox's disk, and are lost with it. It needs
   * `git` in the image; without it every file is kept.
   * @default true
   */
  readonly gitignore?: boolean;
}

/**
 * Where a sandbox that holds the stored files says so. Outside the
 * directory, so `git add -A` there never picks it up.
 */
const markerOf = (root: string) =>
  `/tmp/.alchemy-workspace${root.replaceAll(/[^A-Za-z0-9]+/g, "-")}`;
/** What a guarded command prints, and exits with, in a sandbox that lacks the stored files. */
const MISSING = "alchemy-workspace-missing";
const MISSING_EXIT = 213;

const quote = (text: string) => `'${text.replaceAll("'", `'\\''`)}'`;

const failed = (operation: string, message: string, path?: string) =>
  new SandboxError({
    operation,
    code: "unknown",
    message,
    ...(path === undefined ? {} : { path }),
  });

/**
 * The copy over the calls every sandbox handle has: an archive is written to
 * a file in the sandbox and crosses in parts, through the handle's own file
 * calls where it has them and as base64 through `exec` where it does not.
 */
const transportOf = (handle: SandboxHandle): WorkspaceTransport<SandboxError, never> => {
  const sandbox = sandboxOf(handle);
  const part = handle.files === undefined ? 512 * 1024 : 8 * 1024 * 1024;
  const run: WorkspaceTransport<SandboxError, never>["run"] = (cmd) => sandbox.exec(cmd);
  const checked = (operation: string, cmd: [string, ...string[]]) =>
    Effect.flatMap(run(cmd), (result) =>
      result.exitCode === 0
        ? Effect.succeed(result.stdout)
        : Effect.fail(
            failed(operation, `exited ${result.exitCode}: ${result.stderr.trim().slice(0, 500)}`),
          ),
    );
  /** A directory of the sandbox's own for one copy, removed after it. */
  const scratch = <A>(use: (dir: string) => Effect.Effect<A, SandboxError>) =>
    Effect.flatMap(checked("workspace", ["mktemp", "-d"]), (made) => {
      const dir = made.trim();
      return Effect.ensuring(use(dir), Effect.ignore(run(["rm", "-rf", dir])));
    });
  return {
    fail: (message) => failed("workspace", message),
    run,
    archive: (root, files, receive) =>
      scratch((dir) =>
        Effect.gen(function* () {
          yield* sandbox.writeFile(
            `${dir}/names`,
            files.map((file) => file.path).join("\n") + "\n",
          );
          // tar exits 1 when a file changed or vanished while it was read: the next copy has it.
          const parts = yield* checked("workspace copy out", [
            "sh",
            "-c",
            'cd "$0" && { tar -cf tar -C "$1" -T names; code=$?; [ "$code" -le 1 ] || exit "$code"; } && split -a 4 -b "$2" tar part. && rm tar && ls',
            dir,
            root,
            String(part),
          ]);
          for (const name of parts.split("\n")) {
            if (!name.startsWith("part.")) continue;
            yield* receive(yield* sandbox.readFile(`${dir}/${name}`));
          }
        }),
      ),
    extract: (root, tar) =>
      scratch((dir) =>
        Effect.gen(function* () {
          let held: Array<Uint8Array> = [];
          let heldBytes = 0;
          let index = 0;
          const flush = Effect.suspend(() => {
            if (heldBytes === 0) return Effect.void;
            const bytes = concatBytes(held);
            held = [];
            heldBytes = 0;
            return sandbox.writeFile(`${dir}/part.${String(index++).padStart(8, "0")}`, bytes);
          });
          yield* Stream.runForEach(tar, (bytes) => {
            held.push(bytes);
            heldBytes += bytes.byteLength;
            return heldBytes >= part ? flush : Effect.void;
          });
          yield* flush;
          yield* checked("workspace copy in", [
            "sh",
            "-c",
            'mkdir -p "$1" && cat "$0"/part.* | tar -xf - -C "$1"',
            dir,
            root,
          ]);
        }),
      ),
  };
};

/** What this instance knows of one sandbox. */
interface State {
  /** One copy at a time. */
  readonly gate: Semaphore.Semaphore;
  /** This instance saw the sandbox holding the stored files, and has not suspended it since. */
  active: boolean;
  /** Commands that have ended, and how many of them the store has. */
  ended: number;
  synced: number;
}

/**
 * Keep one directory of every sandbox in a store outside it, on any
 * platform. Provide it over an `AI.Sandboxes` Layer, with a store Layer
 * beneath both: what a command changed in the directory is copied to the
 * store as the command ends, and a sandbox that opens without the files
 * (a new one, or one its platform ended) is given them before its next
 * command runs.
 *
 * The files then outlive the sandbox, a change of its image, and a change
 * of platform. A file in the directory is read and written in the store
 * without starting a sandbox this instance has not used.
 *
 * The copy uses `find`, `stat`, `tar` and `split` from the image, so
 * nothing is installed. Each command waits for one listing of the
 * directory. What git ignores, `node_modules`, and a file over 32 MiB stay
 * in the sandbox. A command a harness
 * runs through a channel of its own (Pi's daemon) is not seen: its changes
 * are copied when the next command through the sandbox ends, or on
 * `suspend`.
 *
 * ### Keep a directory
 * **Example:** A Modal sandbox whose files outlive it
 * ```typescript
 * export const Sandbox = AI.Workspace("/workspace").pipe(
 *   Layer.provide(AIModal.Sandboxes(Base)),
 *   Layer.provide(AICloudflare.DurableObjectWorkspaces),
 * );
 * ```
 *
 * **Example:** Leave build output on the sandbox's disk
 * ```typescript
 * export const Sandbox = AI.Workspace("/workspace", {
 *   exclude: ["node_modules", "dist", ".venv"],
 * }).pipe(
 *   Layer.provide(AIE2B.Sandboxes(Base)),
 *   Layer.provide(AICloudflare.DurableObjectWorkspaces),
 * );
 * ```
 *
 * @layer
 * @provides AI.Sandboxes
 */
export const Workspace = (
  directory: string,
  options: WorkspaceOptions = {},
): Layer.Layer<Sandboxes, never, Sandboxes | WorkspaceStore> =>
  Layer.effect(
    Sandboxes,
    Effect.gen(function* () {
      const inner = yield* Sandboxes;
      const stores = yield* WorkspaceStore;
      const root = directory.replace(/\/+$/, "");
      const marker = markerOf(root);
      const selection = {
        exclude: options.exclude ?? ["node_modules"],
        gitignore: options.gitignore ?? true,
      };
      const states = new Map<string, State>();
      const stateOf = (key: string) => {
        let state = states.get(key);
        if (state === undefined) {
          state = { gate: Semaphore.makeUnsafe(1), active: false, ended: 0, synced: 0 };
          states.set(key, state);
        }
        return state;
      };
      /** A path's place in the workspace, when it is inside it. */
      const inWorkspace = (path: string) =>
        path.startsWith(`${root}/`) ? path.slice(root.length + 1) : undefined;

      /** Names the stored files a sandbox was given: a sandbox given others is not this one. */
      const generationOf = Effect.fnUntraced(function* (storage: WorkspaceStorage) {
        const known = yield* storage.get("generation");
        if (known !== undefined) return known;
        const made = `${yield* Clock.currentTimeMillis}-${yield* Random.nextInt}`;
        yield* storage.set("generation", made);
        return made;
      });

      /** Give the sandbox the stored files, and mark it as holding them. The caller holds the gate. */
      const restore = Effect.fnUntraced(function* (handle: SandboxHandle, key: string) {
        const storage = yield* stores.open(key);
        const transport = transportOf(handle);
        yield* pushWorkspace(transport, storage.files, root, selection);
        const written = yield* transport.run([
          "sh",
          "-c",
          'mkdir -p "$(dirname "$0")" && printf %s "$1" > "$0"',
          marker,
          yield* generationOf(storage),
        ]);
        if (written.exitCode !== 0) {
          return yield* failed("workspace", `marking the sandbox: ${written.stderr.trim()}`);
        }
        yield* storage.set("pending", undefined);
        stateOf(key).active = true;
      });

      /** Make sure the sandbox holds the stored files, and what was written to the store since. */
      const verify = (handle: SandboxHandle, key: string) =>
        stateOf(key).gate.withPermits(1)(
          Effect.gen(function* () {
            const storage = yield* stores.open(key);
            const pending = yield* storage.get("pending");
            const held = yield* transportOf(handle).run(["cat", marker]);
            if (pending === undefined && held.stdout.trim() === (yield* generationOf(storage))) {
              stateOf(key).active = true;
              return;
            }
            yield* restore(handle, key);
          }),
        );

      /** `cmd`, run only in a sandbox that holds the stored files. */
      const marked = (cmd: [string, ...string[]], generation: string): [string, ...string[]] => [
        "sh",
        "-c",
        `[ "$(cat "$0" 2>/dev/null)" = "$1" ] || { echo ${MISSING} >&2; exit ${MISSING_EXIT}; }; shift; exec "$@"`,
        marker,
        generation,
        ...cmd,
      ];

      /** Copy out what a command that just ended changed, unless a later copy already has. */
      const syncOut = (handle: SandboxHandle, key: string) =>
        Effect.suspend(() => {
          const state = stateOf(key);
          const mine = ++state.ended;
          return state.gate.withPermits(1)(
            Effect.gen(function* () {
              if (state.synced >= mine) return;
              const upTo = state.ended;
              const storage = yield* stores.open(key);
              const generation = yield* generationOf(storage);
              const transport = transportOf(handle);
              // A sandbox without the marker is not the one the store was copied
              // from: its listing fails, so nothing is removed from the store
              // on its account.
              yield* pullWorkspace(
                { ...transport, run: (cmd) => transport.run(marked(cmd, generation)) },
                storage.files,
                root,
                selection,
              ).pipe(Effect.tapError(() => Effect.sync(() => void (state.active = false))));
              state.synced = upTo;
            }),
          );
          // A copy that fails is made again by the next one.
        }).pipe(Effect.ignore);

      /** The command, run only in a sandbox that holds the stored files. */
      const guarded = (command: SandboxApi.Command, generation: string): SandboxApi.Command =>
        typeof command === "string"
          ? `[ "$(cat ${quote(marker)} 2>/dev/null)" = ${quote(generation)} ] || { echo ${MISSING} >&2; exit ${MISSING_EXIT}; }\n${command}`
          : marked([...command], generation);

      const wrap = (key: string): SandboxHandle => {
        const opened = inner.open(key);
        const exec: SandboxHandle["exec"] = (command, execOptions) =>
          Effect.gen(function* () {
            const handle = yield* opened;
            const storage = yield* stores.open(key);
            const state = stateOf(key);
            if ((yield* storage.get("pending")) !== undefined) yield* verify(handle, key);
            const run = handle.exec(guarded(command, yield* generationOf(storage)), execOptions);
            let result = yield* run;
            const lacks =
              result.exitCode === MISSING_EXIT &&
              `${result.stderr ?? ""}${result.result ?? ""}`.includes(MISSING);
            if (lacks) {
              yield* state.gate.withPermits(1)(restore(handle, key));
              result = yield* run;
            } else {
              state.active = true;
            }
            yield* syncOut(handle, key);
            return result;
          });
        return {
          exec,
          start: (command, startOptions) =>
            Effect.gen(function* () {
              const handle = yield* opened;
              yield* verify(handle, key);
              const process = yield* handle.start(command, startOptions);
              return {
                // What it wrote is copied once its output ends.
                output: Stream.ensuring(process.output, syncOut(handle, key)),
                kill: () => process.kill(),
              };
            }),
          files: {
            read: (path) =>
              Effect.gen(function* () {
                const relative = inWorkspace(path);
                if (relative !== undefined && !stateOf(key).active) {
                  const stored = yield* (yield* stores.open(key)).files.read(relative);
                  if (stored !== undefined) return stored;
                }
                const handle = yield* opened;
                yield* verify(handle, key);
                return yield* sandboxOf(handle).readFile(path);
              }),
            write: (path, data) =>
              Effect.gen(function* () {
                const relative = inWorkspace(path);
                if (relative !== undefined && !stateOf(key).active) {
                  const storage = yield* stores.open(key);
                  yield* storage.files.write(
                    { path: relative, kind: "file", mode: 0o644 },
                    typeof data === "string" ? new TextEncoder().encode(data) : data,
                    -1,
                  );
                  // The sandbox is given it before its next command.
                  return yield* storage.set("pending", "1");
                }
                const handle = yield* opened;
                yield* verify(handle, key);
                yield* sandboxOf(handle).writeFile(path, data);
                if (relative !== undefined) yield* syncOut(handle, key);
              }),
          },
        };
      };

      return {
        open: (key) => Effect.sync(() => wrap(key)),
        suspend: (key) =>
          Effect.gen(function* () {
            const state = stateOf(key);
            if (state.active) yield* syncOut(yield* inner.open(key), key);
            state.active = false;
            return yield* inner.suspend(key);
          }),
        remove: (key) =>
          Effect.gen(function* () {
            yield* inner.remove(key);
            const storage = yield* stores.open(key);
            yield* storage.files.clear;
            yield* storage.set("generation", undefined);
            yield* storage.set("pending", undefined);
            states.delete(key);
          }),
      };
    }),
  );

/**
 * Runtime controller for `AIDaytona.Sandboxes`. Separated from `Sandboxes.ts`
 * so unit tests can exercise lifecycle transitions, timeouts, and error paths
 * against fake Daytona clients without deploying a stack.
 *
 * @module
 */
import * as Daytona from "@alchemy.run/daytona";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import { sha256 } from "alchemy/Util/sha256";
import { shellQuote } from "alchemy/Util/shell";
import type * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Schedule from "effect/Schedule";
import * as Semaphore from "effect/Semaphore";
import { openWorkspace, removeWorkspace } from "../internal/workspaces.ts";
import { SandboxError, type Sandboxes } from "../Sandbox.ts";
import type { WorkspaceMount } from "../Workspaces.ts";

const SAFE_KEY = /^[a-z0-9-]+$/;

/** Timing knobs for {@link makeDaytonaSandboxes}; defaults match production. */
export interface DaytonaSandboxesTimings {
  readonly pollInterval?: Duration.Input;
  readonly deleteRetryInterval?: Duration.Input;
  readonly stopTimeout?: Duration.Input;
  readonly deleteTimeout?: Duration.Input;
  readonly settleTimeout?: Duration.Input;
}

export interface MakeDaytonaSandboxesInput {
  readonly sandboxes: Daytona.CreateSandboxClient;
  readonly snaps: Daytona.CreateSnapshotClient | undefined;
  readonly workspaces: WorkspaceMount;
  readonly mounts: ReadonlyArray<Daytona.VolumeMount> | undefined;
  readonly isSnapshotBase: boolean;
  readonly suspendAction: "stop" | "pause";
  readonly lifecyclePolicy: {
    readonly idleTimeout: Duration.Input;
    readonly onIdleTimeout: "stop" | "pause";
    readonly timeout: Duration.Input;
    readonly onTimeout: "stop" | "pause";
  };
  readonly scopePrefix: Effect.Effect<string, never, RuntimeContext>;
  readonly timings?: DaytonaSandboxesTimings;
}

export const makeDaytonaSandboxes = (input: MakeDaytonaSandboxesInput): Sandboxes["Service"] => {
  const {
    sandboxes,
    snaps,
    workspaces,
    mounts,
    isSnapshotBase,
    suspendAction,
    lifecyclePolicy,
    scopePrefix,
  } = input;
  const pollInterval = input.timings?.pollInterval ?? "1 second";
  const deleteRetryInterval = input.timings?.deleteRetryInterval ?? "2 seconds";
  const stopTimeout = input.timings?.stopTimeout ?? "1 minute";
  const deleteTimeout = input.timings?.deleteTimeout ?? "1 minute";
  const settleTimeout = input.timings?.settleTimeout ?? "2 minutes";

  // Serialize lifecycle transitions (`open`, `suspend`, `remove`) per key within
  // one host so a concurrent `open` cannot land writes on a source sandbox
  // between snapshot capture and teardown.
  const locks = new Map<string, { readonly sem: Semaphore.Semaphore; count: number }>();
  const withKeyLock = <A, E, R>(
    key: string,
    effect: Effect.Effect<A, E, R>,
  ): Effect.Effect<A, E, R> =>
    Effect.acquireUseRelease(
      Effect.sync(() => {
        let entry = locks.get(key);
        if (entry === undefined) {
          entry = { sem: Semaphore.makeUnsafe(1), count: 0 };
          locks.set(key, entry);
        }
        entry.count += 1;
        return entry;
      }),
      (entry) => entry.sem.withPermits(1)(effect),
      (entry) =>
        Effect.sync(() => {
          entry.count -= 1;
          if (entry.count === 0 && locks.get(key) === entry) {
            locks.delete(key);
          }
        }),
    );

  /** Scope each mounted volume to this sandbox's own subpath. */
  const mountsFor = (key: string): ReadonlyArray<Daytona.VolumeMount> | undefined =>
    mounts?.map((m) => ({
      ...m,
      subpath: m.subpath ? `${m.subpath}/${key}` : key,
    }));

  /** Stack/stage/host/base/namespace-scoped DNS-safe name for a sandbox key (<= 60 chars). */
  const sandboxName = (key: string) =>
    Effect.gen(function* () {
      const prefix = yield* scopePrefix;
      const part =
        key.length > 0 && key.length <= 48 && SAFE_KEY.test(key)
          ? key
          : (yield* sha256(key)).slice(0, 16);
      return `${prefix}${part}`;
    });

  /**
   * Two alternating snapshot slots per key (`<name>-0` / `<name>-1`).
   * Reading both via `get` is strongly consistent (no search lag), and
   * capturing into the inactive slot keeps the previous snapshot intact
   * until the new capture is `ready`.
   */
  const snapshotSlots = (name: string) => [`${name}-0`, `${name}-1`] as const;

  const readSnapshots = (client: Daytona.CreateSnapshotClient, name: string) =>
    Effect.gen(function* () {
      const [slot0, slot1] = snapshotSlots(name);
      const [s0, s1] = yield* Effect.all([client.get(slot0), client.get(slot1)], {
        concurrency: "unbounded",
      });
      const ready = [s0, s1]
        .filter((s): s is Daytona.SnapshotAttributes => s !== undefined && s.status === "ready")
        .sort(
          (a, b) =>
            Date.parse(b.createdAt) - Date.parse(a.createdAt) || b.name.localeCompare(a.name),
        );
      return { slot0, slot1, s0, s1, latest: ready[0] };
    });

  /** The key's sandbox, running: the one there is, or a new one. */
  const createOrWake = (name: string, key: string, snapshot?: string) => {
    const restoringSnapshot = snapshot !== undefined || isSnapshotBase;
    return sandboxes.getOrCreate(
      name,
      restoringSnapshot
        ? {
            ...(snapshot === undefined ? {} : { snapshot }),
            lifecyclePolicy,
          }
        : {
            persistent: true,
            mounts: mountsFor(key),
            lifecyclePolicy,
          },
    );
  };

  /** Bring an already-found sandbox to `running`, or `undefined` if it died/vanished. */
  const wakeExisting = Effect.fn(function* (found: {
    readonly sandbox: Daytona.ScopedDaytonaSandbox;
    readonly status: string;
  }) {
    if (found.status === "running") return found.sandbox;
    let status = found.status;
    if (status === "stopping" || status === "pausing") {
      const settled = yield* found.sandbox.getSandbox({ wait: "running", timeout_ms: 30_000 }).pipe(
        Effect.catchTag("NotFound", () => Effect.undefined),
        Effect.repeat({
          schedule: Schedule.spaced(pollInterval).pipe(Schedule.upTo({ duration: settleTimeout })),
          until: (s) => s === undefined || (s.status !== "stopping" && s.status !== "pausing"),
        }),
      );
      if (settled === undefined) return undefined;
      if (settled.status === "stopping" || settled.status === "pausing") {
        return yield* new Daytona.StateTimeout({
          kind: "sandbox",
          id: found.sandbox.sandboxId,
          want: ["stopped", "paused", "running"],
          last: settled.status,
        });
      }
      status = settled.status;
      if (status === "running") return found.sandbox;
    }
    if (status === "deleted" || status === "deleting" || status === "lost" || status === "failed") {
      return undefined;
    }
    if (status === "stopped") {
      yield* found.sandbox.startSandbox().pipe(
        Effect.catchTags({
          Conflict: () => Effect.void,
          NotFound: () => Effect.void,
        }),
      );
    } else if (status === "paused") {
      yield* found.sandbox.resumeSandbox().pipe(
        Effect.catchTags({
          Conflict: () => Effect.void,
          NotFound: () => Effect.void,
        }),
      );
    }
    return yield* sandboxes
      .waitUntilRunning(found.sandbox.sandboxId)
      .pipe(Effect.catchTag("NotFound", () => Effect.undefined));
  });

  /** Delete a sandbox and wait until Daytona confirms teardown, so mounts detach and re-open doesn't race. */
  const deleteAndWait = Effect.fn(function* (sandbox: Daytona.ScopedDaytonaSandbox) {
    if (mounts !== undefined) {
      // Daytona can leave a mounted volume attached if a running or stopping
      // persistent sandbox is deleted directly; wait for it to reach `stopped`
      // first so the volume detaches cleanly.
      const current = yield* sandbox
        .getSandbox()
        .pipe(Effect.catchTag("NotFound", () => Effect.undefined));
      if (current?.status === "running" || current?.status === "stopping") {
        if (current.status === "running") {
          yield* sandbox.stopSandbox().pipe(
            Effect.catchTags({
              Conflict: () => Effect.void,
              NotFound: () => Effect.void,
            }),
          );
        }
        const stopped = yield* sandbox.getSandbox({ wait: "stopped", timeout_ms: 30_000 }).pipe(
          Effect.catchTag("NotFound", () => Effect.undefined),
          Effect.repeat({
            schedule: Schedule.spaced(pollInterval).pipe(Schedule.upTo({ duration: stopTimeout })),
            until: (s) => s === undefined || (s.status !== "running" && s.status !== "stopping"),
          }),
        );
        if (
          stopped !== undefined &&
          (stopped.status === "running" || stopped.status === "stopping")
        ) {
          return yield* new Daytona.StateTimeout({
            kind: "sandbox",
            id: sandbox.sandboxId,
            want: ["stopped"],
            last: stopped.status,
          });
        }
      }
    }
    yield* sandboxes.delete(sandbox.sandboxId).pipe(
      Effect.retry({
        while: (e) => e._tag === "DeleteLockTimeout" || e._tag === "Conflict",
        schedule: Schedule.spaced(deleteRetryInterval),
        times: 10,
      }),
    );
    const final = yield* sandbox.getSandbox().pipe(
      Effect.catchTag("NotFound", () => Effect.undefined),
      Effect.repeat({
        schedule: Schedule.spaced(pollInterval).pipe(Schedule.upTo({ duration: deleteTimeout })),
        until: (s) => s === undefined || s.status === "deleted" || s.status === "lost",
      }),
    );
    if (final !== undefined && final.status !== "deleted" && final.status !== "lost") {
      return yield* new Daytona.StateTimeout({
        kind: "sandbox",
        id: sandbox.sandboxId,
        want: ["deleted"],
        last: final.status,
      });
    }
  });

  const openSandbox = Effect.fn(function* (key: string) {
    const name = yield* sandboxName(key);
    if (snaps === undefined) return yield* createOrWake(name, key);
    const found = yield* sandboxes.find(name);
    if (found !== undefined) {
      const woke = yield* wakeExisting(found);
      if (woke !== undefined) return woke;
    }
    const { latest } = yield* readSnapshots(snaps, name);
    // Restore by immutable snapshot ID (not slot name) so every capture gets a
    // distinct create-request identity and never exhausts idempotency replays.
    return yield* createOrWake(name, key, latest?.snapshotId);
  });

  return {
    open: (key) =>
      withKeyLock(
        key,
        Effect.flatMap(openSandbox(key), (sandbox) => openWorkspace(workspaces, key, sandbox)),
      ),
    suspend: (key) =>
      withKeyLock(
        key,
        Effect.gen(function* () {
          const name = yield* sandboxName(key);
          const found = yield* sandboxes.find(name);
          if (found === undefined) return;
          if (snaps !== undefined) {
            // Daytona captures full snapshots only from a running VM.
            const sandbox = yield* wakeExisting(found);
            if (sandbox === undefined) return;
            const live = yield* sandbox
              .getSandbox()
              .pipe(Effect.catchTag("NotFound", () => Effect.undefined));
            if (live === undefined) return;
            const restoredFromId = live.snapshot?.id;
            const { slot0, slot1, s0, s1, latest } = yield* readSnapshots(snaps, name);
            // Never overwrite the slot the live sandbox was restored from: if
            // a previous suspend failed after capture before deleting the
            // sandbox, overwriting the other slot stays safe because Daytona
            // refuses to delete a snapshot a live sandbox depends on.
            const target =
              restoredFromId !== undefined && restoredFromId === s0?.snapshotId
                ? slot1
                : restoredFromId !== undefined && restoredFromId === s1?.snapshotId
                  ? slot0
                  : latest?.name === slot0
                    ? slot1
                    : slot0;
            const targetExisting = target === slot0 ? s0 : s1;
            const previous = target === slot0 ? s1 : s0;
            if (targetExisting !== undefined) {
              yield* snaps.delete(targetExisting.snapshotId);
            }
            yield* snaps.capture({ sandboxId: sandbox.sandboxId, name: target });
            // Delete the sandbox before deleting the previous snapshot, since
            // Daytona refuses to delete a snapshot while a sandbox restored
            // from it is still alive.
            yield* deleteAndWait(sandbox);
            if (previous !== undefined) {
              yield* snaps.delete(previous.snapshotId);
            }
            return;
          }
          if (found.status === "running") {
            yield* (
              suspendAction === "pause" ? found.sandbox.pauseSandbox() : found.sandbox.stopSandbox()
            ).pipe(Effect.catchTag("Conflict", () => Effect.void));
          }
        }),
      ),
    remove: (key) =>
      withKeyLock(
        key,
        Effect.gen(function* () {
          const name = yield* sandboxName(key);
          // A failed sandbox never runs again, but it's still there to delete.
          const found = yield* sandboxes.find(name, { includeFailed: true });
          if (snaps !== undefined) {
            if (found !== undefined) yield* deleteAndWait(found.sandbox);
            const [slot0, slot1] = snapshotSlots(name);
            yield* Effect.all([snaps.delete(slot0), snaps.delete(slot1)], {
              concurrency: "unbounded",
            });
            return;
          }
          const failed = found?.status === "failed";
          if (found !== undefined && (failed || !workspaces.lasting)) {
            yield* deleteAndWait(found.sandbox);
          }
          if (!workspaces.lasting) return;
          // Reuse an existing live sandbox when we already have one; otherwise
          // create one to empty the workspace that outlives it.
          const existing = found !== undefined && !failed ? yield* wakeExisting(found) : undefined;
          const sandbox = existing ?? (yield* createOrWake(name, key));
          if (mounts !== undefined) {
            // Each sandbox mounts only its own subpath at `directory`: empty
            // its contents (including dotfiles, without shell ARG_MAX limits)
            // without removing the mountpoint itself (EBUSY).
            const { directory } = yield* workspaces.open(key);
            if (directory !== undefined) {
              const quoted = shellQuote(directory);
              const cleaned = yield* sandbox.exec(
                `find ${quoted} -mindepth 1 -maxdepth 1 -exec rm -rf -- {} +`,
                { cwd: "/" },
              );
              if ((cleaned.exitCode ?? 0) !== 0) {
                const detail = (cleaned.stderr || cleaned.stdout || "").trim();
                return yield* new SandboxError({
                  operation: "remove",
                  code: "exec_failed",
                  path: directory,
                  message: `Failed to empty workspace ${directory} (exit ${cleaned.exitCode})${detail ? `: ${detail}` : ""}`,
                });
              }
            }
          } else {
            yield* removeWorkspace(workspaces, key, Effect.succeed(sandbox));
          }
          yield* deleteAndWait(sandbox);
        }),
      ),
  };
};

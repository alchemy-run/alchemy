import * as snapshots from "@distilled.cloud/daytona/v2/snapshots";
import { unownedUnlessPrevious } from "alchemy/AdoptPolicy";
import { isResolved } from "alchemy/Diff";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import { declarable } from "./internal/Declared.ts";
import { isOwnedName, resolveName } from "./internal/Names.ts";
import { parentPending } from "./internal/Pending.ts";
import { resolved, type Ref } from "./internal/Ref.ts";
import {
  deleteSnapshotById,
  getSnapshot,
  toSnapshotAttributes,
  waitForSnapshot,
} from "./internal/Snapshots.ts";
import { rejectV0State } from "./internal/V0State.ts";
import { waitUntilGone } from "./internal/Wait.ts";
import type { Providers } from "./Providers.ts";

/** A sandbox, by id. Accepts a `Daytona.Sandbox` or `{ sandboxId }`. */
export type SnapshotSandboxRef = { readonly sandboxId: string };

export interface SnapshotProps {
  /**
   * Project-unique snapshot name. If omitted, a unique name is generated from
   * the stack, stage, and logical ID. Changing it replaces the snapshot.
   */
  name?: string;
  /**
   * The Linux sandbox whose full memory and disk state is captured.
   * Changing it replaces the snapshot.
   */
  sandbox: Ref<SnapshotSandboxRef>;
}

export interface SnapshotAttributes {
  /** Snapshot ID (`snap_...`). */
  snapshotId: string;
  /** Snapshot name. */
  name: string;
  /** Snapshot status (`ready` once usable). */
  status: string;
  /** Sandbox class (`linux`). */
  class: snapshots.SnapshotClass;
  /** Snapshot kind (`full` — captures memory and disk). */
  kind: snapshots.SnapshotKind;
  /** Home region ID. */
  regionId: string;
  /** Every region where the snapshot is available. */
  regionIds: string[];
  /** Source sandbox ID, or `undefined` if the source sandbox was deleted. */
  sourceSandboxId: string | undefined;
  /** Disk size in bytes, once ready. */
  bytes: number | undefined;
  /** Memory size in bytes, once ready. */
  memoryBytes: number | undefined;
  /** When the snapshot was created. */
  createdAt: string;
}

export type Snapshot = Resource<
  "Daytona.Snapshot",
  SnapshotProps,
  SnapshotAttributes,
  never,
  Providers,
  SnapshotLookup
>;

/** Props for {@link Snapshot.lookup}: find a snapshot by ID or name. */
export interface SnapshotLookup {
  /** Snapshot ID (`snap_...`) or name. */
  id: string;
}

/**
 * A Daytona full snapshot (`snap_...`): the memory and disk state of a
 * running or paused persistent Linux {@link Sandbox}, captured at deploy.
 * Sandboxes restored from it come back with their running processes, so they
 * can serve sooner than a cold boot whose server still has to start.
 * Restoring takes about 2.7 s; starting a stopped sandbox (0.6–0.85 s) or
 * booting an {@link Image} cold (~0.75 s) is faster when you don't need the
 * memory.
 *
 * Distinct from {@link Image}, which builds or pulls a filesystem to boot
 * from (what Daytona v0 called a snapshot).
 *
 * :::caution
 * Only a persistent (`persistent: true`) Linux sandbox with no volume
 * mounted can be captured. Snapshots are immutable: changing `name` or
 * `sandbox` replaces the snapshot, and the old one is deleted.
 * :::
 *
 * ### Capturing a Sandbox Snapshot
 * The snapshot is captured once, on the first deploy. Later deploys keep it
 * even when the source sandbox changes; change `name` to capture again.
 *
 * **Example:** Capture a warm sandbox's memory and disk state
 * ```typescript
 * import { Base } from "./images.ts";
 *
 * export const DevBox = Daytona.Sandbox("DevBox", { image: Base, persistent: true });
 *
 * export const Checkpoint = Daytona.Snapshot("Checkpoint", {
 *   sandbox: DevBox,
 * });
 * ```
 *
 * **Example:** Name it, and capture again by changing the name
 * ```typescript
 * import { DevBox } from "./sandboxes.ts";
 *
 * export const Checkpoint = Daytona.Snapshot("Checkpoint", {
 *   name: "agent-warm",
 *   sandbox: DevBox,
 * });
 * ```
 *
 * ### Restoring a Declared Sandbox
 * A restored sandbox keeps the snapshot's resources, env, secrets, network
 * policy and volumes. Setting `image`, `cpu`, `memoryMib`, `diskMib`,
 * `persistent`, `mounts` or (without `main`) `env` beside `snapshot` fails
 * with `SnapshotRestoreUnsupportedProps`.
 *
 * **Example:** Boot a sandbox from the checkpoint
 * ```typescript
 * import { Checkpoint } from "./sandboxes.ts";
 *
 * export const Restored = Daytona.Sandbox("Restored", {
 *   snapshot: Checkpoint,
 *   labels: { role: "agent" },
 * });
 * ```
 *
 * ### Restoring at Request Time
 * **Example:** Make the snapshot the boot source of runtime sandboxes
 * ```typescript
 * import { Checkpoint } from "./sandboxes.ts";
 *
 * export default class Api extends Cloudflare.Worker<Api>()(
 *   "Api",
 *   { main: import.meta.url },
 *   Effect.gen(function* () {
 *     // init
 *     const sandboxes = yield* Daytona.CreateSandbox(Checkpoint);
 *     return {
 *       fetch: Effect.gen(function* () {
 *         // runtime: restores memory and disk, processes already running
 *         const sandbox = yield* sandboxes.create({
 *           lifecyclePolicy: { timeout: "15 minutes", onTimeout: "delete" },
 *         });
 *         return yield* HttpServerResponse.json({ sandboxId: sandbox.sandboxId });
 *       }).pipe(Effect.orDie),
 *     };
 *   }).pipe(Effect.provide(Daytona.CreateSandboxHttp)),
 * ) {}
 * ```
 *
 * ### Capturing at Request Time
 * Use the {@link CreateSnapshot} binding to checkpoint sandboxes a host
 * created; those snapshots aren't part of the stack.
 *
 * **Example:** Checkpoint a runtime sandbox
 * ```typescript
 * // init
 * const sandboxes = yield* Daytona.CreateSandbox();
 * const snaps = yield* Daytona.CreateSnapshot({ prefix: "ckpt-" });
 * // runtime
 * const runId = "run-42";
 * const sandbox = yield* sandboxes.getOrCreate("agent", { persistent: true });
 * const saved = yield* snaps.capture({ sandboxId: sandbox.sandboxId, name: `ckpt-${runId}` });
 * ```
 *
 * ### Looking up an Existing Snapshot
 * **Example:** Reference a snapshot managed outside this stack
 * ```typescript
 * const checkpoint = Daytona.Snapshot.lookup({ id: "warm-agent-v1" });
 * export const FromCheckpoint = Daytona.Sandbox("FromCheckpoint", { snapshot: checkpoint });
 * ```
 *
 * @resource
 * @product Snapshot
 */
export const Snapshot = declarable<Snapshot>()(Resource<Snapshot>("Daytona.Snapshot"));

export const SnapshotProvider = () =>
  Provider.effect(
    Snapshot,
    Effect.succeed({
      stables: ["snapshotId", "createdAt"],
      list: Effect.fn(function* () {
        // `GET /snapshots` answers `Gone` on current deployments; search is the list.
        const all = yield* snapshots.searchSnapshots.items({}).pipe(Stream.runCollect);
        return Array.from(all).map(toSnapshotAttributes);
      }),
      diff: Effect.fn(function* ({ id, olds, news, output }) {
        yield* rejectV0State("Daytona.Snapshot", output, "kind");
        if (output === undefined) return undefined;
        // A sandbox's ID is stable, so an unresolved source on an existing
        // snapshot means the sandbox is being created or replaced: capture it again.
        const props = news as SnapshotProps;
        if (parentPending(props.sandbox)) {
          return {
            action: "replace",
            // Create first only with a generated name. An explicit name that is
            // pending may resolve back to the same name: created first, the
            // replacement would find and keep the old snapshot, which cleanup
            // then deletes. Deleting first can leave no snapshot if the deploy
            // fails before the rebuild; the next deploy then finds none and
            // creates it again.
            deleteFirst:
              props.name !== undefined && (!isResolved(props.name) || props.name === output.name),
          } as const;
        }
        if (!isResolved(news)) return undefined;
        const name = yield* resolveName(
          id,
          news.name,
          news.name === undefined ? output.name : undefined,
        );
        const sandboxId = resolved(news.sandbox).sandboxId;
        // Prefer the observed `output.sourceSandboxId` when available (since during
        // adoption the planner seeds `olds` with desired props); fall back to `olds`
        // only when the source sandbox was already deleted (`sourceSandboxId === undefined`).
        const previousSandboxId =
          output.sourceSandboxId ??
          (olds !== undefined ? resolved(olds.sandbox).sandboxId : undefined);
        if (
          name !== output.name ||
          (previousSandboxId !== undefined && sandboxId !== previousSandboxId)
        ) {
          // A generated name gets a fresh physical name per generation, so the
          // replacement can be created first and the old one deleted after its
          // dependents move (a sandbox restored from the snapshot may still use it).
          // Only a user-chosen name that stays the same must delete first.
          return {
            action: "replace",
            deleteFirst: news.name !== undefined && name === output.name,
          } as const;
        }
      }),
      lookup: Effect.fn(function* ({ id }) {
        const found = yield* getSnapshot(id);
        return found === undefined ? undefined : toSnapshotAttributes(found);
      }),
      read: Effect.fn(function* ({ id, olds, output, previous }) {
        yield* rejectV0State("Daytona.Snapshot", output, "kind");
        const name = yield* resolveName(id, olds?.name, output?.name);
        const byId = output ? yield* getSnapshot(output.snapshotId) : undefined;
        const found = byId ?? (yield* getSnapshot(name));
        if (found === undefined) return undefined;
        const attrs = toSnapshotAttributes(found);
        const isSameId = output !== undefined && found.id === output.snapshotId;
        return (yield* isOwnedName(id, found.name, isSameId))
          ? attrs
          : unownedUnlessPrevious(attrs, previous, "snapshotId");
      }),
      reconcile: Effect.fn(function* ({ id, news, output, session }) {
        yield* rejectV0State("Daytona.Snapshot", output, "kind");
        const name = yield* resolveName(id, news.name, output?.name);
        const sandboxId = resolved(news.sandbox).sandboxId;
        const ownedByName = yield* isOwnedName(id, name, false);

        // Observe — reuse by saved/adopted ID, or by name only when generated by this stack.
        const byId = output ? yield* getSnapshot(output.snapshotId) : undefined;
        const current = byId ?? (yield* getSnapshot(name));
        const canReuseCurrent =
          current !== undefined &&
          current.name === name &&
          ((output !== undefined && current.id === output.snapshotId) || ownedByName);
        if (canReuseCurrent && current.status !== "failed" && current.status !== "deleting") {
          const ready = current.status === "ready" ? current : yield* waitForSnapshot(current.id);
          return toSnapshotAttributes(ready);
        }
        if (current !== undefined && current.status === "deleting") {
          yield* waitUntilGone(
            "snapshot",
            current.id,
            getSnapshot(current.id).pipe(Effect.map((s) => s !== undefined)),
            "5 minutes",
          );
        } else if (canReuseCurrent && current.status === "failed") {
          yield* deleteSnapshotById(current.id);
        }

        // Ensure
        yield* session.note(`Capturing snapshot ${name} from sandbox ${sandboxId}...`);
        const op = yield* snapshots
          .createSandboxSnapshot({
            sandbox_id: sandboxId,
            name,
          })
          .pipe(
            Effect.map((created) => created.id),
            Effect.catchTag("Conflict", (err) =>
              ownedByName
                ? getSnapshot(name).pipe(
                    Effect.flatMap((found) =>
                      found !== undefined &&
                      found.status !== "failed" &&
                      found.status !== "deleting"
                        ? Effect.succeed(found.id)
                        : Effect.fail(err),
                    ),
                  )
                : Effect.fail(err),
            ),
          );
        const ready = yield* waitForSnapshot(op);
        return toSnapshotAttributes(ready);
      }),
      delete: Effect.fn(function* ({ output }) {
        yield* rejectV0State("Daytona.Snapshot", output, "kind");
        yield* deleteSnapshotById(output.snapshotId);
      }),
    }),
  );

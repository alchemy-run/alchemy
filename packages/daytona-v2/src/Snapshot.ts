import * as snapshots from "@distilled.cloud/daytona-v2/snapshots";
import { unownedUnlessPrevious } from "alchemy/AdoptPolicy";
import { isResolved } from "alchemy/Diff";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import { declarable } from "./internal/Declared.ts";
import { isOwnedName, resolveName } from "./internal/Names.ts";
import { resolved, type Ref } from "./internal/Ref.ts";
import { waitForStatus, waitUntilGone } from "./internal/Wait.ts";
import type { Providers } from "./Providers.ts";

/** A sandbox, by id. Accepts a `DaytonaV2.Sandbox` or `{ sandboxId }`. */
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
  "DaytonaV2.Snapshot",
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
 * A Daytona v2 full snapshot: captures both memory and disk state of a
 * running or paused Linux {@link Sandbox}, so new sandboxes can resume
 * instantaneously from that exact point via `DaytonaV2.Sandbox({ snapshot })`.
 *
 * Distinct from {@link Image}, which builds or pulls container/VM filesystem
 * images. Snapshots are immutable: changing `name` or `sandbox` replaces the
 * snapshot.
 *
 * ### Capturing a Sandbox Snapshot
 * **Example:** Capture a warm sandbox's memory and disk state
 * ```typescript
 * export const Checkpoint = DaytonaV2.Snapshot("Checkpoint", {
 *   sandbox: DevBox,
 * });
 *
 * export const Restored = DaytonaV2.Sandbox("Restored", {
 *   snapshot: Checkpoint,
 * });
 * ```
 *
 * ### Looking up an Existing Snapshot
 * **Example:** Reference a snapshot managed outside this stack
 * ```typescript
 * const checkpoint = DaytonaV2.Snapshot.lookup({ id: "warm-agent-v1" });
 * ```
 *
 * @resource
 * @product Snapshot
 */
export const Snapshot = declarable<Snapshot>()(Resource<Snapshot>("DaytonaV2.Snapshot"));

export const toSnapshotAttributes = (s: snapshots.Snapshot): SnapshotAttributes => ({
  snapshotId: s.id,
  name: s.name,
  status: s.status,
  class: s.class,
  kind: s.kind,
  regionId: s.region_id,
  regionIds: s.region_ids,
  sourceSandboxId: s.sandbox_id ?? undefined,
  bytes: s.bytes ?? undefined,
  memoryBytes: s.memory_bytes ?? undefined,
  createdAt: s.created_at,
});

export const getSnapshot = (idOrName: string) =>
  snapshots.getSnapshot({ id: idOrName }).pipe(Effect.catchTag("NotFound", () => Effect.undefined));

export const waitForSnapshot = (idOrName: string) =>
  waitForStatus({
    kind: "snapshot",
    id: idOrName,
    observe: snapshots.getSnapshot({ id: idOrName, wait: "ready", timeout_ms: 30_000 }),
    want: ["ready"],
    fail: ["failed"],
    reason: (s) => s.error,
    budget: "20 minutes",
  });

export const deleteSnapshotById = Effect.fn(function* (idOrName: string) {
  // The SDK itself retries `SandboxTransitionInProgress` (409, honouring Retry-After).
  yield* snapshots
    .deleteSnapshot({ id: idOrName })
    .pipe(Effect.catchTag("NotFound", () => Effect.void));
  yield* waitUntilGone(
    "snapshot",
    idOrName,
    getSnapshot(idOrName).pipe(Effect.map((s) => s !== undefined)),
    "5 minutes",
  );
});

export const SnapshotProvider = () =>
  Provider.effect(
    Snapshot,
    Effect.succeed({
      stables: ["snapshotId", "createdAt"],
      list: Effect.fn(function* () {
        const all = yield* snapshots.listSnapshots.items({}).pipe(
          Stream.catchTag("Gone", () => snapshots.searchSnapshots.items({})),
          Stream.runCollect,
        );
        return Array.from(all).map(toSnapshotAttributes);
      }),
      diff: Effect.fn(function* ({ id, olds, news, output }) {
        if (!isResolved(news) || output === undefined) return undefined;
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
          // dependents move (Daytona refuses to delete an image a sandbox uses).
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
        yield* deleteSnapshotById(output.snapshotId);
      }),
    }),
  );

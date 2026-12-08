import * as snapshots from "@distilled.cloud/daytona/v2/snapshots";
import * as Effect from "effect/Effect";
import type { SnapshotAttributes } from "../Snapshot.ts";
import { waitForStatus, waitUntilGone } from "./Wait.ts";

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

import { makeDaytonaSandboxes } from "@alchemy.run/ai/Daytona/internal";
import { SandboxError } from "@alchemy.run/ai/Sandbox";
import type { WorkspaceMount } from "@alchemy.run/ai/Workspaces";
import * as Daytona from "@alchemy.run/daytona";
import { describe, expect, test } from "@alchemy.run/test";
import { RuntimeContext } from "alchemy/RuntimeContext";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";

const tags = ["unit", "provider:daytona"];

const runtimeCtx = {
  get: () => Effect.die("unused"),
  set: () => Effect.die("unused"),
  has: () => Effect.succeed(false),
  all: () => Effect.succeed({}),
} as unknown as RuntimeContext["Service"];

interface FakeSnapshot {
  snapshotId: string;
  name: string;
  status: string;
  createdAt: string;
  sourceSandboxId: string | undefined;
}

interface FakeSandboxRecord {
  id: string;
  name: string;
  status: string;
  snapshot?: { id: string; name?: string | null } | null;
  mounts?: ReadonlyArray<Daytona.VolumeMount>;
  execHistory: string[];
  stopCalls: number;
  pauseCalls: number;
}

const makeHarness = (options?: {
  readonly failNextDelete?: () => boolean;
  readonly keepStatusOnStop?: string;
  readonly keepStatusOnDelete?: string;
  readonly execExitCode?: number;
  readonly execStderr?: string;
  readonly onCaptureStart?: () => Effect.Effect<void>;
}) => {
  let nextSbx = 1;
  let nextSnap = 1;
  let clockMs = Date.parse("2026-12-26T18:00:00.000Z");

  const sandboxMap = new Map<string, FakeSandboxRecord>();
  const snapshotMap = new Map<string, FakeSnapshot>();
  const createSnapshotsPassed: Array<string | undefined> = [];
  const deleteLog: string[] = [];

  const handleOf = (rec: FakeSandboxRecord): Daytona.ScopedDaytonaSandbox =>
    ({
      sandboxId: rec.id,
      name: rec.name,
      regionId: "us-east",
      toolboxProxyUrl: "https://toolbox.test",
      exec: (command: string) =>
        Effect.sync(() => {
          rec.execHistory.push(command);
          return {
            exitCode: options?.execExitCode ?? 0,
            stdout: "",
            stderr: options?.execStderr ?? "",
            result: "",
          };
        }),
      start: () => Effect.die("unused"),
      getSandbox: () =>
        Effect.sync(() => ({
          id: rec.id,
          name: rec.name,
          status: rec.status,
          snapshot: rec.snapshot ?? null,
          region_id: "us-east",
          class: "linux",
          cpu: 1,
          cores_max: 2,
          memory_mib: 1024,
          disk_mib: 10240,
          port_map: [],
          persistent: true,
        })),
      stopSandbox: () =>
        Effect.sync(() => {
          rec.stopCalls += 1;
          rec.status = options?.keepStatusOnStop ?? "stopped";
          return { id: rec.id, status: rec.status };
        }),
      pauseSandbox: () =>
        Effect.sync(() => {
          rec.pauseCalls += 1;
          rec.status = "paused";
          return { id: rec.id, status: rec.status };
        }),
      startSandbox: () =>
        Effect.sync(() => {
          rec.status = "running";
          return { id: rec.id, status: "running" };
        }),
      resumeSandbox: () =>
        Effect.sync(() => {
          rec.status = "running";
          return { id: rec.id, status: "running" };
        }),
    }) as unknown as Daytona.ScopedDaytonaSandbox;

  const findLiveRecord = (name: string, includeFailed = false) => {
    for (const rec of sandboxMap.values()) {
      if (rec.name !== name) continue;
      if (rec.status === "deleted" || rec.status === "deleting" || rec.status === "lost") continue;
      if (!includeFailed && rec.status === "failed") continue;
      return rec;
    }
    return undefined;
  };

  const sandboxes = {
    find: (name: string, opts?: { readonly includeFailed?: boolean }) =>
      Effect.sync(() => {
        const rec = findLiveRecord(name, opts?.includeFailed);
        return rec === undefined ? undefined : { sandbox: handleOf(rec), status: rec.status };
      }),
    getOrCreate: (name: string, input?: Daytona.CreateSandboxInput) =>
      Effect.sync(() => {
        const existing = findLiveRecord(name);
        if (existing !== undefined) {
          existing.status = "running";
          return handleOf(existing);
        }
        createSnapshotsPassed.push(input?.snapshot);
        const snap =
          input?.snapshot === undefined
            ? undefined
            : [...snapshotMap.values()].find(
                (s) => s.snapshotId === input.snapshot || s.name === input.snapshot,
              );
        const rec: FakeSandboxRecord = {
          id: `sbx_${nextSbx++}`,
          name,
          status: "running",
          snapshot: snap ? { id: snap.snapshotId, name: snap.name } : null,
          mounts: input?.mounts,
          execHistory: [],
          stopCalls: 0,
          pauseCalls: 0,
        };
        sandboxMap.set(rec.id, rec);
        return handleOf(rec);
      }),
    waitUntilRunning: (sandboxId: string) =>
      Effect.sync(() => {
        const rec = sandboxMap.get(sandboxId);
        if (rec === undefined) throw new Error("missing sandbox");
        rec.status = "running";
        return handleOf(rec);
      }),
    delete: (sandboxId: string) =>
      Effect.gen(function* () {
        if (options?.failNextDelete?.()) {
          return yield* Effect.fail(new Error("simulated delete failure") as any);
        }
        const rec = sandboxMap.get(sandboxId);
        if (rec !== undefined) {
          rec.status = options?.keepStatusOnDelete ?? "deleted";
          deleteLog.push(`sandbox:${rec.id}`);
        }
      }),
  } as unknown as Daytona.CreateSandboxClient;

  const snaps = {
    get: (idOrName: string) =>
      Effect.sync(() => {
        for (const s of snapshotMap.values()) {
          if (s.snapshotId === idOrName || s.name === idOrName) {
            return {
              ...s,
              class: "linux" as const,
              kind: "full" as const,
              regionId: "us-east",
              regionIds: ["us-east"],
              bytes: 1024,
              memoryBytes: 1024,
            } satisfies Daytona.SnapshotAttributes;
          }
        }
        return undefined;
      }),
    capture: (input: Daytona.CaptureSnapshotInput) =>
      Effect.gen(function* () {
        if (options?.onCaptureStart !== undefined) {
          yield* options.onCaptureStart();
        }
        for (const s of snapshotMap.values()) {
          if (s.name === input.name) {
            return yield* Effect.fail({
              _tag: "Conflict",
              message: `snapshot ${input.name} already exists`,
            } as any);
          }
        }
        clockMs += 1000;
        const created: FakeSnapshot = {
          snapshotId: `snap_${nextSnap++}`,
          name: input.name,
          status: "ready",
          createdAt: new Date(clockMs).toISOString(),
          sourceSandboxId: input.sandboxId,
        };
        snapshotMap.set(created.snapshotId, created);
        return {
          ...created,
          class: "linux" as const,
          kind: "full" as const,
          regionId: "us-east",
          regionIds: ["us-east"],
          bytes: 1024,
          memoryBytes: 1024,
        } satisfies Daytona.SnapshotAttributes;
      }),
    delete: (idOrName: string) =>
      Effect.gen(function* () {
        const target = [...snapshotMap.values()].find(
          (s) => s.snapshotId === idOrName || s.name === idOrName,
        );
        if (target === undefined) return;
        // Mirror real Daytona: refuse to delete a snapshot while a live sandbox depends on it.
        for (const rec of sandboxMap.values()) {
          if (
            rec.status !== "deleted" &&
            rec.status !== "lost" &&
            rec.snapshot?.id === target.snapshotId
          ) {
            return yield* Effect.fail({
              _tag: "Conflict",
              message: `sandbox ${rec.id} still references snapshot ${target.snapshotId}`,
            } as any);
          }
        }
        snapshotMap.delete(target.snapshotId);
        deleteLog.push(`snapshot:${target.snapshotId}`);
      }),
  } as unknown as Daytona.CreateSnapshotClient;

  return { sandboxMap, snapshotMap, createSnapshotsPassed, deleteLog, sandboxes, snaps };
};

const snapshotWorkspaceMount: WorkspaceMount = {
  lasting: true,
  open: () => Effect.succeed({ directory: "/workspace" }),
  native: { platform: "AIDaytona.Sandboxes", options: { kind: "snapshot" } },
};

const volumeMountEntry: Daytona.VolumeMount = {
  volume: { volumeId: "vol_test" },
  path: "/mnt/workspaces",
  subpath: "workspaces",
};

const volumeWorkspaceMount: WorkspaceMount = {
  lasting: true,
  open: () => Effect.succeed({ directory: "/mnt/workspaces" }),
  mounts: { platform: "AIDaytona.Sandboxes", entries: [volumeMountEntry] },
};

const defaultLifecycle = {
  idleTimeout: "15 minutes",
  onIdleTimeout: "stop",
  timeout: "8 hours",
  onTimeout: "stop",
} as const;

const fastTimings = {
  pollInterval: "5 millis",
  deleteRetryInterval: "5 millis",
  stopTimeout: "30 millis",
  deleteTimeout: "30 millis",
  settleTimeout: "30 millis",
} as const;

describe("AIDaytona.Sandboxes lifecycle unit", { tags }, () => {
  test.live(
    "recovers cleanly from an interrupted suspend where capture succeeded before sandbox deletion failed",
    () =>
      Effect.gen(function* () {
        let shouldFailDelete = false;
        const h = makeHarness({
          failNextDelete: () => {
            if (!shouldFailDelete) return false;
            shouldFailDelete = false;
            return true;
          },
        });
        const service = makeDaytonaSandboxes({
          sandboxes: h.sandboxes,
          snaps: h.snaps,
          workspaces: snapshotWorkspaceMount,
          mounts: undefined,
          isSnapshotBase: false,
          suspendAction: "stop",
          lifecyclePolicy: defaultLifecycle,
          scopePrefix: Effect.succeed("ws-11111111-"),
          timings: fastTimings,
        });

        // Cycle 1: boot from image -> suspend -> captures slot 0 (`snap_1`)
        yield* service.open("sess");
        yield* service.suspend("sess");
        expect([...h.snapshotMap.values()].map((s) => s.name)).toEqual(["ws-11111111-sess-0"]);

        // Cycle 2: restore from `snap_1`, then simulate teardown failure AFTER capturing slot 1 (`snap_2`)
        yield* service.open("sess");
        shouldFailDelete = true;
        const failed = yield* Effect.exit(service.suspend("sess"));
        expect(Exit.isFailure(failed)).toBe(true);
        // Both slot 0 (still referenced by live sandbox!) and slot 1 exist now.
        expect(h.snapshotMap.size).toBe(2);

        // Retry suspend: must NOT try to delete slot 0 before deleting the live sandbox;
        // must replace slot 1, delete the live sandbox, and then delete slot 0.
        yield* service.suspend("sess");
        expect([...h.snapshotMap.values()].map((s) => s.name)).toEqual(["ws-11111111-sess-1"]);
        expect([...h.sandboxMap.values()].every((s) => s.status === "deleted")).toBe(true);
      }).pipe(Effect.provideService(RuntimeContext, runtimeCtx)),
  );

  test.live(
    "restores by immutable snapshotId across 12 suspend/open cycles so every restore gets a distinct create identity",
    () =>
      Effect.gen(function* () {
        const h = makeHarness();
        const service = makeDaytonaSandboxes({
          sandboxes: h.sandboxes,
          snaps: h.snaps,
          workspaces: snapshotWorkspaceMount,
          mounts: undefined,
          isSnapshotBase: false,
          suspendAction: "stop",
          lifecyclePolicy: defaultLifecycle,
          scopePrefix: Effect.succeed("ws-22222222-"),
          timings: fastTimings,
        });

        for (let i = 0; i < 12; i++) {
          yield* service.open("sess");
          yield* service.suspend("sess");
        }
        // First open booted from image (`undefined`); next 11 restores each got a distinct `snap_...` ID.
        expect(h.createSnapshotsPassed[0]).toBeUndefined();
        const restoredIds = h.createSnapshotsPassed.slice(1);
        expect(restoredIds).toHaveLength(11);
        expect(new Set(restoredIds).size).toBe(11);
        expect(restoredIds.every((id) => id?.startsWith("snap_"))).toBe(true);
        // Only the single latest slot remains stored.
        expect(h.snapshotMap.size).toBe(1);
      }).pipe(Effect.provideService(RuntimeContext, runtimeCtx)),
  );

  test.live(
    "fails volume remove with SandboxError and preserves the sandbox when cleanup exits non-zero",
    () =>
      Effect.gen(function* () {
        const h = makeHarness({ execExitCode: 1, execStderr: "permission denied" });
        const service = makeDaytonaSandboxes({
          sandboxes: h.sandboxes,
          snaps: undefined,
          workspaces: volumeWorkspaceMount,
          mounts: [volumeMountEntry],
          isSnapshotBase: false,
          suspendAction: "stop",
          lifecyclePolicy: defaultLifecycle,
          scopePrefix: Effect.succeed("ws-33333333-"),
          timings: fastTimings,
        });

        yield* service.open("sess");
        const error = yield* Effect.flip(service.remove("sess"));
        expect(error).toBeInstanceOf(SandboxError);
        expect((error as SandboxError).message).toContain("permission denied");
        // Sandbox must not have been deleted so cleanup remains retryable.
        const [rec] = [...h.sandboxMap.values()];
        expect(rec?.status).toBe("running");
        expect(rec?.execHistory.at(-1)).toContain(
          "find '/mnt/workspaces' -mindepth 1 -maxdepth 1 -exec rm -rf -- {} +",
        );
      }).pipe(Effect.provideService(RuntimeContext, runtimeCtx)),
  );

  test.live(
    "fails with Daytona.StateTimeout when stop or delete wait expires, and waits on already-stopping mounted sandboxes",
    () =>
      Effect.gen(function* () {
        // 1. Stop wait expiry fails with StateTimeout
        const stopStuck = makeHarness({ keepStatusOnStop: "stopping" });
        const stopSvc = makeDaytonaSandboxes({
          sandboxes: stopStuck.sandboxes,
          snaps: undefined,
          workspaces: volumeWorkspaceMount,
          mounts: [volumeMountEntry],
          isSnapshotBase: false,
          suspendAction: "stop",
          lifecyclePolicy: defaultLifecycle,
          scopePrefix: Effect.succeed("ws-44444444-"),
          timings: fastTimings,
        });
        yield* stopSvc.open("sess");
        const stopErr = yield* Effect.flip(stopSvc.remove("sess"));
        expect(stopErr).toBeInstanceOf(Daytona.StateTimeout);
        expect((stopErr as Daytona.StateTimeout).want).toEqual(["stopped"]);

        // 2. Delete wait expiry fails with StateTimeout
        const delStuck = makeHarness({ keepStatusOnDelete: "deleting" });
        const delSvc = makeDaytonaSandboxes({
          sandboxes: delStuck.sandboxes,
          snaps: undefined,
          workspaces: volumeWorkspaceMount,
          mounts: [volumeMountEntry],
          isSnapshotBase: false,
          suspendAction: "stop",
          lifecyclePolicy: defaultLifecycle,
          scopePrefix: Effect.succeed("ws-55555555-"),
          timings: fastTimings,
        });
        yield* delSvc.open("sess");
        const delErr = yield* Effect.flip(delSvc.remove("sess"));
        expect(delErr).toBeInstanceOf(Daytona.StateTimeout);
        expect((delErr as Daytona.StateTimeout).want).toEqual(["deleted"]);

        // 3. Already-stopping mounted sandbox waits without calling stopSandbox again
        const stopping = makeHarness({ keepStatusOnStop: "stopping" });
        const stoppingSvc = makeDaytonaSandboxes({
          sandboxes: stopping.sandboxes,
          snaps: undefined,
          workspaces: { lasting: false, open: () => Effect.succeed({ directory: undefined }) },
          mounts: [volumeMountEntry],
          isSnapshotBase: false,
          suspendAction: "stop",
          lifecyclePolicy: defaultLifecycle,
          scopePrefix: Effect.succeed("ws-66666666-"),
          timings: fastTimings,
        });
        yield* stoppingSvc.open("sess");
        const [rec] = [...stopping.sandboxMap.values()];
        rec!.status = "stopping";
        const alreadyStoppingErr = yield* Effect.flip(stoppingSvc.remove("sess"));
        expect(alreadyStoppingErr).toBeInstanceOf(Daytona.StateTimeout);
        expect(rec!.stopCalls).toBe(0);
      }).pipe(Effect.provideService(RuntimeContext, runtimeCtx)),
  );

  test.live(
    "serializes concurrent open and suspend for the same key so open restores from the new snapshot",
    () =>
      Effect.gen(function* () {
        const captureStarted = yield* Deferred.make<void>();
        const releaseCapture = yield* Deferred.make<void>();
        const h = makeHarness({
          onCaptureStart: () =>
            Deferred.succeed(captureStarted, undefined).pipe(
              Effect.andThen(Deferred.await(releaseCapture)),
            ),
        });
        const service = makeDaytonaSandboxes({
          sandboxes: h.sandboxes,
          snaps: h.snaps,
          workspaces: snapshotWorkspaceMount,
          mounts: undefined,
          isSnapshotBase: false,
          suspendAction: "stop",
          lifecyclePolicy: defaultLifecycle,
          scopePrefix: Effect.succeed("ws-77777777-"),
          timings: fastTimings,
        });

        yield* service.open("sess");
        const suspendFiber = yield* Effect.forkChild(service.suspend("sess"));
        yield* Deferred.await(captureStarted);

        // Concurrent `open` while `suspend` is mid-capture must wait until teardown finishes.
        const openFiber = yield* Effect.forkChild(service.open("sess"));
        yield* Effect.yieldNow;
        expect(h.sandboxMap.size).toBe(1);

        yield* Deferred.succeed(releaseCapture, undefined);
        yield* Fiber.join(suspendFiber);
        yield* Fiber.join(openFiber);

        // A second sandbox was created from the newly captured snapshot (`snap_1`),
        // not the deleted source sandbox (`sbx_1`).
        expect(h.sandboxMap.size).toBe(2);
        expect(h.sandboxMap.get("sbx_1")?.status).toBe("deleted");
        expect(h.sandboxMap.get("sbx_2")?.status).toBe("running");
        expect(h.sandboxMap.get("sbx_2")?.snapshot?.id).toBe("snap_1");
      }).pipe(Effect.provideService(RuntimeContext, runtimeCtx)),
  );

  test.live(
    "isolates two sandboxes instances sharing a client when given distinct scope prefixes",
    () =>
      Effect.gen(function* () {
        const h = makeHarness();
        const a = makeDaytonaSandboxes({
          sandboxes: h.sandboxes,
          snaps: h.snaps,
          workspaces: snapshotWorkspaceMount,
          mounts: undefined,
          isSnapshotBase: false,
          suspendAction: "stop",
          lifecyclePolicy: defaultLifecycle,
          scopePrefix: Effect.succeed("ws-aaaaaaaa-"),
          timings: fastTimings,
        });
        const b = makeDaytonaSandboxes({
          sandboxes: h.sandboxes,
          snaps: h.snaps,
          workspaces: snapshotWorkspaceMount,
          mounts: undefined,
          isSnapshotBase: false,
          suspendAction: "stop",
          lifecyclePolicy: defaultLifecycle,
          scopePrefix: Effect.succeed("ws-bbbbbbbb-"),
          timings: fastTimings,
        });

        yield* a.open("shared-key");
        yield* b.open("shared-key");
        expect([...h.sandboxMap.values()].map((s) => s.name)).toEqual([
          "ws-aaaaaaaa-shared-key",
          "ws-bbbbbbbb-shared-key",
        ]);
        yield* a.suspend("shared-key");
        expect(h.sandboxMap.get("sbx_1")?.status).toBe("deleted");
        expect(h.sandboxMap.get("sbx_2")?.status).toBe("running");
      }).pipe(Effect.provideService(RuntimeContext, runtimeCtx)),
  );
});

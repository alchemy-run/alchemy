import * as DaytonaV2 from "@alchemy.run/daytona/v2";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as snapshots from "@distilled.cloud/daytona/v2/snapshots";
import * as Provider from "alchemy/Provider";
import * as Effect from "effect/Effect";
import * as Schedule from "effect/Schedule";

const { test } = Test.make({ providers: DaytonaV2.providers() });

const find = (id: string) =>
  snapshots.getSnapshot({ id }).pipe(Effect.catchTag("NotFound", () => Effect.undefined));

/** The snapshot IDs the provider's `list` finds (snapshot search, which can lag a change briefly). */
const listed = (until: (ids: ReadonlyArray<string>) => boolean) =>
  Effect.gen(function* () {
    const provider = yield* Provider.findProvider(DaytonaV2.Snapshot);
    return (yield* provider.list()).map((s) => s.snapshotId);
  }).pipe(Effect.repeat({ schedule: Schedule.spaced("2 seconds"), until, times: 15 }));

test.provider(
  "capture a v2 snapshot from a running sandbox, restore a sandbox from it, destroy all",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const deployed = yield* stack.deploy(
        Effect.gen(function* () {
          const source = yield* DaytonaV2.Sandbox("Source", {
            persistent: true,
          });
          const snap = yield* DaytonaV2.Snapshot("Checkpoint", {
            sandbox: source,
          });
          const restored = yield* DaytonaV2.Sandbox("Restored", {
            snapshot: snap,
          });
          return { source, snap, restored };
        }),
      );
      expect(deployed.snap.status).toBe("ready");
      expect(deployed.snap.sourceSandboxId).toBe(deployed.source.sandboxId);
      expect(deployed.restored.status).toBe("running");

      const observed = yield* find(deployed.snap.snapshotId);
      expect(observed?.status).toBe("ready");
      expect(yield* listed((ids) => ids.includes(deployed.snap.snapshotId))).toContain(
        deployed.snap.snapshotId,
      );

      yield* stack.destroy();
      expect(yield* find(deployed.snap.snapshotId)).toBeUndefined();
    }),
  { tags: ["provider:daytona-v2", "live"], timeout: 120_000 },
);

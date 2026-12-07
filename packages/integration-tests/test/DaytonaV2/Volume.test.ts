import * as DaytonaV2 from "@alchemy.run/daytona-v2";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as volumes from "@distilled.cloud/daytona/v2/volumes";
import * as Effect from "effect/Effect";
import * as Schedule from "effect/Schedule";

const { test } = Test.make({ providers: DaytonaV2.providers() });

// Disk volumes are a per-organization entitlement. Set DAYTONA_TEST_DISK_VOLUMES=1
// on an entitled organization to run the lifecycle; otherwise the probe below
// pins the typed rejection.
const diskVolumes = !!process.env.DAYTONA_TEST_DISK_VOLUMES;

test.provider.skipIf(diskVolumes)(
  "an organization without disk volumes rejects a volume with FeatureNotEnabled",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const refused = yield* stack
        .deploy(DaytonaV2.Volume("Data", { sizeGib: 10 }))
        .pipe(Effect.flip);
      expect(refused).toBeInstanceOf(volumes.FeatureNotEnabled);
      yield* stack.destroy();
    }),
  { tags: ["provider:daytona-v2", "live"], timeout: 120_000 },
);

const volumeStatus = (id: string) =>
  volumes.getVolume({ id }).pipe(
    Effect.map((v) => v.status),
    Effect.catchTag("NotFound", () => Effect.succeed("deleted" as const)),
  );

const waitDeleted = (id: string) =>
  volumeStatus(id).pipe(
    Effect.repeat({
      schedule: Schedule.spaced("2 seconds"),
      until: (s) => s === "deleted",
      times: 20,
    }),
  );

test.provider.skipIf(!diskVolumes)(
  "create a v2 volume, keep it on redeploy, replace it on rename, delete it",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const created = yield* stack.deploy(DaytonaV2.Volume("Data", { sizeGib: 10 }));
      expect(created.status).toBe("ready");
      expect(yield* volumeStatus(created.volumeId)).toBe("ready");

      const again = yield* stack.deploy(DaytonaV2.Volume("Data", { sizeGib: 10 }));
      expect(again.volumeId).toBe(created.volumeId);

      const renamed = yield* stack.deploy(
        DaytonaV2.Volume("Data", { name: `${created.name}-renamed`, sizeGib: 10 }),
      );
      expect(renamed.volumeId).not.toBe(created.volumeId);
      expect(yield* waitDeleted(created.volumeId)).toBe("deleted");

      yield* stack.destroy();
      expect(yield* waitDeleted(renamed.volumeId)).toBe("deleted");
    }),
  { tags: ["provider:daytona-v2", "live"], timeout: 120_000 },
);

import * as DaytonaV2 from "@alchemy.run/daytona/v2";
import { describe, expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as volumes from "@distilled.cloud/daytona/v2/volumes";
import * as Alchemy from "alchemy";
import { Stage } from "alchemy/Stage";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as Schedule from "effect/Schedule";
import { fxName } from "./fixtures/bindings/resources.ts";
import VolumesHost from "./fixtures/volumes/host.ts";
import RemountHost, { RemountVolume } from "./fixtures/volumes/remountHost.ts";
import { MOUNT_PATH, SharedBucket } from "./fixtures/volumes/resources.ts";

const { test, beforeAll, afterAll, deploy, destroy } = Test.make({
  providers: DaytonaV2.providers(),
});

// The host mints its keys at deploy, which needs a signed-in profile.
const Stack = Alchemy.Stack(
  "DaytonaV2VolumeBindingsStack",
  { providers: DaytonaV2.providers(), state: Alchemy.localState() },
  Effect.gen(function* () {
    const stage = yield* Stage;
    const volume = yield* SharedBucket;
    const host = yield* VolumesHost;
    return { stage, url: host.url.as<string>(), volumeId: volume.volumeId.as<string>() };
  }),
);

const deployed = beforeAll(deploy(Stack));
afterAll.skipIf(!!process.env.NO_DESTROY)(destroy(Stack));

/** GET a route once the host serves; only the wait for a fresh preview URL is retried. */
const route = (base: string, path: string) =>
  Effect.gen(function* () {
    const client = HttpClient.filterStatusOk(yield* HttpClient.HttpClient);
    yield* client
      .get(base)
      .pipe(Effect.retry({ schedule: Schedule.spaced("2 seconds"), times: 15 }));
    return (yield* client
      .get(new URL(path, base).toString())
      .pipe(Effect.flatMap((r) => r.json))) as Record<string, unknown>;
  });

// Disk volumes are a per-organization feature (`disk_volumes`). Set
// DAYTONA_TEST_DISK_VOLUMES=1 on an entitled organization to create one at
// runtime; otherwise the probe pins the typed rejection.
const diskVolumes = !!process.env.DAYTONA_TEST_DISK_VOLUMES;

describe("DaytonaV2 volume bindings", { tags: ["provider:daytona-v2", "live"] }, () => {
  test(
    "MountVolume mounts a stack volume into the host and into a sandbox the host creates",
    Effect.gen(function* () {
      const { url, volumeId } = yield* deployed;
      expect(yield* route(url, "/mount")).toEqual({
        volumeId,
        path: MOUNT_PATH,
        text: "written by the host",
        inBox: "from-box",
      });
    }),
    { timeout: 180_000 },
  );

  test(
    "CreateVolume creates, finds, lists, searches and deletes a bucket volume within its prefix",
    Effect.gen(function* () {
      const { url, stage } = yield* deployed;
      expect(yield* route(url, "/volumes")).toEqual({
        name: fxName(stage, "vol"),
        type: "bucket",
        status: "ready",
        reused: true,
        got: true,
        listed: true,
        searched: true,
        outsidePrefix: true,
        gone: true,
      });
    }),
    { timeout: 180_000 },
  );

  test.skipIf(diskVolumes)(
    "CreateVolume on an organization without disk volumes is refused with FeatureNotEnabled",
    Effect.gen(function* () {
      const { url } = yield* deployed;
      expect(yield* route(url, "/disk")).toEqual({
        refused: "FeatureNotEnabled",
        feature: "disk_volumes",
      });
    }),
    { timeout: 180_000 },
  );

  test.skipIf(!diskVolumes)(
    "CreateVolume creates and deletes a disk volume",
    Effect.gen(function* () {
      const { url } = yield* deployed;
      expect(yield* route(url, "/disk")).toEqual({ created: true, type: "disk", sizeGib: 10 });
    }),
    { timeout: 180_000 },
  );

  test(
    "CreateSnapshot lists a captured snapshot through search, narrowed to its prefix",
    Effect.gen(function* () {
      const { url } = yield* deployed;
      expect(yield* route(url, "/snapshots")).toEqual({
        found: true,
        inAll: true,
        allInPrefix: true,
        absent: 0,
      });
    }),
    { timeout: 180_000 },
  );
});

/** Whether a volume is deleted, read out of band; deletion finishes asynchronously. */
const volumeDeleted = (volumeId: string) =>
  volumes.getVolume({ id: volumeId }).pipe(
    Effect.map((v) => v.status === "deleted"),
    Effect.catchTag("NotFound", () => Effect.succeed(true)),
    Effect.repeat({ schedule: Schedule.spaced("2 seconds"), until: (gone) => gone, times: 20 }),
  );

// Mounts are fixed when a sandbox is created, so a host whose mounted volume is
// replaced must be replaced too, in the same deploy.
test.provider(
  "replacing a volume mounted through MountVolume replaces its host in one deploy",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const deployWith = (volumeName: string) =>
        stack
          .deploy(
            Effect.gen(function* () {
              const volume = yield* RemountVolume;
              const host = yield* RemountHost;
              return { volume, host };
            }),
          )
          .pipe(
            Effect.provide(
              ConfigProvider.layerAdd(
                ConfigProvider.fromUnknown({ DAYTONA_FX_REMOUNT_VOLUME: volumeName }),
                { asPrimary: true },
              ),
            ),
          );
      const first = yield* deployWith(fxName(stack.stage, "remount-a"));
      expect(first.host.mounts).toEqual([{ volumeId: first.volume.volumeId, path: MOUNT_PATH }]);
      expect(yield* route(first.host.url!, "/")).toEqual({
        volumeId: first.volume.volumeId,
        text: "through the mount",
      });

      // Unchanged, the host stays.
      const again = yield* deployWith(fxName(stack.stage, "remount-a"));
      expect(again.host.sandboxId).toBe(first.host.sandboxId);

      // Renaming the volume replaces it, and the host that mounts it.
      const second = yield* deployWith(fxName(stack.stage, "remount-b"));
      expect(second.volume.volumeId).not.toBe(first.volume.volumeId);
      expect(second.host.sandboxId).not.toBe(first.host.sandboxId);
      expect(second.host.mounts).toEqual([{ volumeId: second.volume.volumeId, path: MOUNT_PATH }]);
      expect(yield* route(second.host.url!, "/")).toEqual({
        volumeId: second.volume.volumeId,
        text: "through the mount",
      });
      expect(yield* volumeDeleted(first.volume.volumeId)).toBe(true);

      yield* stack.destroy();
      expect(yield* volumeDeleted(second.volume.volumeId)).toBe(true);
    }),
  { tags: ["provider:daytona-v2", "live"], timeout: 300_000 },
);

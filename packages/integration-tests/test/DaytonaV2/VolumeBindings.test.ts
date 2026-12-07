import * as DaytonaV2 from "@alchemy.run/daytona/v2";
import { describe, expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as Alchemy from "alchemy";
import { Stage } from "alchemy/Stage";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as Schedule from "effect/Schedule";
import { fxName } from "./fixtures/bindings/resources.ts";
import VolumesHost from "./fixtures/volumes/host.ts";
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

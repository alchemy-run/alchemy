import * as DaytonaV2 from "@alchemy.run/daytona/v2";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Layer from "effect/Layer";
import { MOUNT_PATH, NodeWithCaImage } from "./resources.ts";

/**
 * The volume {@link RemountHost} mounts. Its name comes from
 * `DAYTONA_FX_REMOUNT_VOLUME`, so a test can rename it, which replaces it.
 */
export const RemountVolume = Effect.gen(function* () {
  const name = yield* Config.String("DAYTONA_FX_REMOUNT_VOLUME").pipe(Config.withDefault(""));
  return yield* DaytonaV2.Volume("RemountVolume", {
    type: "bucket",
    ...(name === "" ? {} : { name }),
  });
});

/** A host that mounts {@link RemountVolume} and reports the volume it reaches at runtime. */
export default class RemountHost extends DaytonaV2.Sandbox<RemountHost>()(
  "RemountHost",
  { image: NodeWithCaImage, main: import.meta.url, public: true },
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const data = yield* DaytonaV2.MountVolume(yield* RemountVolume, { path: MOUNT_PATH });
    return {
      fetch: Effect.gen(function* () {
        // Write and read a file through the mount.
        const file = `${data.path}/remount.txt`;
        yield* fs.writeFileString(file, "through the mount");
        const text = yield* fs.readFileString(file);
        yield* fs.remove(file);
        return yield* HttpServerResponse.json({
          // A stack volume's ID is resolved from the host's environment at runtime.
          volumeId:
            typeof data.volume.volumeId === "string"
              ? data.volume.volumeId
              : yield* data.volume.volumeId,
          text,
        });
      }).pipe(Effect.orDie),
    };
  }).pipe(Effect.provide(Layer.mergeAll(DaytonaV2.MountVolumeLive))),
) {}

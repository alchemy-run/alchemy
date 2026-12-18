import * as GCP from "@alchemy.run/gcp";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import { CAPACITY_REGION } from "../../zones.ts";
import { Nfs, NFS_PATH } from "./bindings-host.ts";

/**
 * Effect-native Cloud Run Job that writes to {@link Nfs}'s share. It
 * declares no networking: the mount gives it egress on the instance's
 * network. Deployed from {@link ../Bindings.test.ts}.
 */
export default class FilestoreMountJob extends GCP.Run.Job<FilestoreMountJob>()(
  "FilestoreMountJob",
  { main: import.meta.url, location: CAPACITY_REGION },
  Effect.gen(function* () {
    const nfs = yield* GCP.Filestore.MountInstance(yield* Nfs, { path: NFS_PATH });
    const fs = yield* FileSystem.FileSystem;
    return {
      run: fs.writeFileString(`${nfs.path}/job.txt`, "written by a job").pipe(Effect.orDie),
    };
  }).pipe(Effect.provide(GCP.Filestore.MountInstanceLive)),
) {}

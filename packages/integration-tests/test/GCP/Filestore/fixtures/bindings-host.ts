import * as GCP from "@alchemy.run/gcp";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import { serveProbes } from "../../bindingHost.ts";
import { CAPACITY_REGION, CAPACITY_ZONE } from "../../zones.ts";

/** BASIC_HDD instance: draws on the standard-storage quota and supports backups. */
export const Nfs = GCP.Filestore.Instance("Nfs", {
  location: CAPACITY_ZONE,
  tier: "BASIC_HDD",
  fileShares: [{ name: "share1", capacityGb: 1024 }],
});

export const Nightly = Effect.gen(function* () {
  const instance = yield* Nfs;
  return yield* GCP.Filestore.Backup("Nightly", {
    sourceInstance: instance.name,
    sourceFileShare: "share1",
    location: CAPACITY_REGION,
  });
});

/** Where the host mounts {@link Nfs}'s share. */
export const NFS_PATH = "/mnt/nfs";

/**
 * Effect-native Cloud Run service exercising the instance and backup
 * bindings as its own runtime service account. Deployed from
 * {@link ../Bindings.test.ts}.
 */
export default class FilestoreBindingsHost extends GCP.Function<FilestoreBindingsHost>()(
  "FilestoreBindingsHost",
  {
    main: import.meta.url,
    invokerIamDisabled: true,
    // The mount gives the host Direct VPC egress on the instance's
    // network; run it in the instance's region.
    location: CAPACITY_REGION,
  },
  Effect.gen(function* () {
    const getInstance = yield* GCP.Filestore.GetInstance(yield* Nfs);
    const getBackup = yield* GCP.Filestore.GetBackup(yield* Nightly);
    const nfs = yield* GCP.Filestore.MountInstance(yield* Nfs, { path: NFS_PATH });
    const fs = yield* FileSystem.FileSystem;

    return {
      fetch: serveProbes({
        getInstance: getInstance(),
        getBackup: getBackup(),
        mountInstance: Effect.gen(function* () {
          const file = `${nfs.path}/probe.txt`;
          yield* fs.writeFileString(file, "written over NFS");
          return { text: yield* fs.readFileString(file) };
        }),
      }),
    };
  }).pipe(
    Effect.provide(GCP.Filestore.GetInstanceHttp),
    Effect.provide(GCP.Filestore.GetBackupHttp),
    Effect.provide(GCP.Filestore.MountInstanceLive),
  ),
) {}

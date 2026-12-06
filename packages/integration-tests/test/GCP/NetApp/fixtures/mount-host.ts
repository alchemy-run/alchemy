import * as GCP from "@alchemy.run/gcp";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import { serveProbes } from "../../bindingHost.ts";

/** Where the host mounts {@link Share}. */
export const SHARE_PATH = "/mnt/share";

export const Pool = GCP.NetApp.StoragePool("Pool", {
  network: "default",
  serviceLevel: "STANDARD",
  capacityGib: 2048,
});

/** NFSv3 volume any address on the network may mount read-write. */
export const Share = Effect.gen(function* () {
  const pool = yield* Pool;
  return yield* GCP.NetApp.Volume("Share", {
    storagePool: pool.name,
    protocols: ["NFSV3"],
    capacityGib: 100,
    exportPolicy: {
      rules: [
        {
          allowedClients: "0.0.0.0/0",
          accessType: "READ_WRITE",
          nfsv3: true,
          hasRootAccess: "true",
        },
      ],
    },
  });
});

/**
 * Effect-native Cloud Run service that mounts {@link Share} over NFS.
 * Deployed from {@link ../Volume.test.ts}.
 */
export default class NetAppMountHost extends GCP.Function<NetAppMountHost>()(
  "NetAppMountHost",
  {
    main: import.meta.url,
    invokerIamDisabled: true,
    template: {
      executionEnvironment: "EXECUTION_ENVIRONMENT_GEN2",
      vpcAccess: {
        networkInterfaces: [{ network: "default", subnetwork: "default" }],
        egress: "PRIVATE_RANGES_ONLY",
      },
    },
  },
  Effect.gen(function* () {
    const share = yield* GCP.NetApp.MountVolume(yield* Share, { path: SHARE_PATH });
    const fs = yield* FileSystem.FileSystem;
    return {
      fetch: serveProbes({
        mountVolume: Effect.gen(function* () {
          const file = `${share.path}/probe.txt`;
          yield* fs.writeFileString(file, "written over NFS");
          return { text: yield* fs.readFileString(file) };
        }),
      }),
    };
  }).pipe(Effect.provide(GCP.NetApp.MountVolumeLive)),
) {}

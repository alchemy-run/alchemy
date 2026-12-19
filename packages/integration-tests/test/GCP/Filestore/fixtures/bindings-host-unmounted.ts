import * as GCP from "@alchemy.run/gcp";
import * as Effect from "effect/Effect";
import { serveProbes } from "../../bindingHost.ts";
import { CAPACITY_REGION } from "../../zones.ts";
import { Nfs, Nightly } from "./bindings-host.ts";

/**
 * {@link ./bindings-host.ts}'s host after its program stopped mounting the
 * share: deploying it over that host must remove the NFS volume and the
 * VPC egress the mount added. Deployed from {@link ../Bindings.test.ts}.
 */
export default class FilestoreBindingsHostUnmounted extends GCP.Function<FilestoreBindingsHostUnmounted>()(
  "FilestoreBindingsHost",
  {
    main: import.meta.url,
    invokerIamDisabled: true,
    location: CAPACITY_REGION,
  },
  Effect.gen(function* () {
    const getInstance = yield* GCP.Filestore.GetInstance(yield* Nfs);
    const getBackup = yield* GCP.Filestore.GetBackup(yield* Nightly);
    return {
      fetch: serveProbes({ getInstance: getInstance(), getBackup: getBackup() }),
    };
  }).pipe(
    Effect.provide(GCP.Filestore.GetInstanceHttp),
    Effect.provide(GCP.Filestore.GetBackupHttp),
  ),
) {}

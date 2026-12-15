import * as Azure from "@alchemy.run/azure";
import * as GCP from "@alchemy.run/gcp";
import * as Effect from "effect/Effect";
import { serveProbes } from "../../GCP/bindingHost.ts";

export const GcpHostAccount = Azure.Storage.StorageAccount("GcpHostAccount", {});

/** The container the Cloud Run host writes to and reads back. */
export const GcpHostFiles = Effect.gen(function* () {
  const account = yield* GcpHostAccount;
  return yield* Azure.Storage.BlobContainer("GcpHostFiles", {
    storageAccount: account.storageAccountName,
  });
});

/**
 * Effect-native Cloud Run service using an Azure blob container. It runs as
 * a Google service account, so it reaches Azure by exchanging its Google ID
 * token for Azure tokens, not with a client secret. Deployed from
 * {@link ../AzureBindings.test.ts}.
 */
export default class AzureFederatedHost extends GCP.Function<AzureFederatedHost>()(
  "AzureFederatedHost",
  { main: import.meta.url, location: "us-central1", invokerIamDisabled: true },
  Effect.gen(function* () {
    const files = yield* Azure.Storage.BlobContainerReadWrite(yield* GcpHostFiles);
    return {
      fetch: serveProbes({
        roundtrip: Effect.gen(function* () {
          yield* files.put("from-cloud-run", "hello from cloud run", {
            contentType: "text/plain",
          });
          const blob = yield* files.get("from-cloud-run");
          return { text: blob?.text() };
        }),
      }),
    };
  }).pipe(Effect.provide(Azure.Storage.BlobContainerReadWriteHttp)),
) {}

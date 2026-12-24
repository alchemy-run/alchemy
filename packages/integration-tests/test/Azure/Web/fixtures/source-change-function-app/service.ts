import * as Azure from "@alchemy.run/azure";
import * as Output from "alchemy/Output";
import * as Effect from "effect/Effect";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import { sourceChangeMarker } from "./marker.ts";

const Plan = Azure.Web.AppServicePlan("SourceChangeFnPlan", { sku: "FC1" });
const Storage = Azure.Storage.StorageAccount("SourceChangeFnStorage");
const Releases = Effect.gen(function* () {
  const account = yield* Storage;
  return yield* Azure.Storage.BlobContainer("SourceChangeFnReleases", {
    storageAccount: account.storageAccountName,
  });
});

/**
 * An Effect-native Flex Consumption Function App whose only change between deploys is the source of an imported module
 * (`marker.ts`). Deployed from {@link ../../FunctionApp.test.ts}.
 */
export default class SourceChangeFunctionApp extends Azure.Web.FunctionApp<SourceChangeFunctionApp>()(
  "SourceChangeFunctionApp",
  Effect.gen(function* () {
    const plan = yield* Plan;
    const account = yield* Storage;
    const releases = yield* Releases;
    return {
      main: import.meta.url,
      serverFarmId: plan.appServicePlanId,
      hostStorageAccountId: account.storageAccountId,
      flexConsumption: {
        deploymentStorageUrl: Output.interpolate`${account.primaryEndpoints.blob}${releases.containerName}`,
        deploymentStorageAuthentication: { type: "SystemAssignedIdentity" as const },
        maximumInstanceCount: 40,
      },
    };
  }),
  Effect.gen(function* () {
    return { fetch: Effect.succeed(HttpServerResponse.text(sourceChangeMarker)) };
  }),
) {}

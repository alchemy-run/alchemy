import * as Azure from "@alchemy.run/azure";
import type { AzureOpError } from "@distilled.cloud/azure";
import * as hybridconnectivity from "@distilled.cloud/azure/hybridconnectivity";
import * as Effect from "effect/Effect";
import { MinimumLogLevel } from "effect/References";
import * as Schedule from "effect/Schedule";
import { fixtureUuid } from "../fixture-ids.ts";

export const logLevel = Effect.provideService(
  MinimumLogLevel,
  process.env.DEBUG ? "Debug" : "Info",
);

export const tags = ["provider:azure", "provider:azure:hybridconnectivity", "live"];

/** Poll an out-of-band GET until it reports a typed not-found. */
export const waitGone = <A, R>(get: Effect.Effect<A, AzureOpError, R>) =>
  get.pipe(
    Effect.as("found" as const),
    Effect.catchTag(["ResourceNotFound", "ResourceGroupNotFound", "NotFound"], () =>
      Effect.succeed("gone" as const),
    ),
    Effect.repeat({
      schedule: Schedule.spaced("5 seconds"),
      until: (status) => status === "gone",
      times: 24,
    }),
  );

/**
 * Fixture identity for pre-registering Arc machines without an agent: a
 * PKCS#1 RSA public key (generated once, no private key kept).
 */
export const fixturePublicKey =
  "MIIBCgKCAQEAqB72SMX+EJZIkpTSteGm7YVERSZMz/iBOpd0xkv3OBzHlJA1E4WbK5+gxu7Xr0boJ9nLvWacOWsxSeBaHggJnjnRGSV/AWt+VY6M8K1FGCqms7W8t3MrjuMuTr3UgLiqRXOY2QpnqPlIX6YDq5/+nsqi7btGHXvsmJ+0qKAv84NyFlS3f6lpgmNUgpAV+NMR95BBdYTGFqwVpIj1fnjXY/LVKYPCnN/6JMGUvSn4BdCbWUCam8Wi2kHVNl0jkdoGFL+Lq72uPydoHs+7N6bheshpPwdX0drvykvdEx3UaZYOApy8l20tZ69yJqPTSqfms+KUStMj30ZhgI2CBVke3wIDAQAB";

/**
 * Two pre-registered (unconnected) Arc machines in one resource group. Arc
 * refuses a VM ID another machine in the subscription already uses ("The
 * provided VM Id is already in use"), so each suite passes its own `suite`
 * label and the host IDs derive from it.
 */
export const machines = (suite: string) =>
  Effect.gen(function* () {
    const group = yield* Azure.Resources.ResourceGroup("Group", {
      location: "eastus",
    });
    const machineA = yield* Azure.HybridCompute.Machine("MachineA", {
      resourceGroup: group.resourceGroupName,
      vmId: fixtureUuid(`hybridconnectivity-${suite}-a`),
      clientPublicKey: fixturePublicKey,
      osType: "linux",
    });
    const machineB = yield* Azure.HybridCompute.Machine("MachineB", {
      resourceGroup: group.resourceGroupName,
      vmId: fixtureUuid(`hybridconnectivity-${suite}-b`),
      clientPublicKey: fixturePublicKey,
      osType: "linux",
    });
    return { group, machineA, machineB };
  });

export const subscriptionId = Effect.map(
  Azure.AzureEnvironment.current,
  (env) => env.subscriptionId,
);

/** Out-of-band GET of a public cloud connector. */
export const getConnector = (resourceGroupName: string, publicCloudConnector: string) =>
  Effect.flatMap(subscriptionId, (subscriptionId) =>
    hybridconnectivity.GetPublicCloudConnector({
      subscriptionId,
      resourceGroupName,
      publicCloudConnector,
    }),
  );

/** Fake AWS account IDs: creating a connector needs no access to AWS. */
export const fixtureAwsAccountA = "123456789012";
export const fixtureAwsAccountB = "123456789013";

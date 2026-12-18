import * as AWS from "@alchemy.run/aws";
import { ResourceProvider } from "@alchemy.run/aws/BackupExternal";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as external from "@distilled.cloud/aws/backup-external";
import * as Effect from "effect/Effect";
import * as Schedule from "effect/Schedule";
import { expectDeployFails } from "../../lookup.ts";
import { PendingAppliance } from "./fixtures.ts";

const { test } = Test.make({ providers: AWS.providers() });

const tags = ["provider:aws", "provider:aws:backup-external", "live"];

// A resource provider needs an appliance with an activated node, which takes
// appliance hardware (or an EC2 appliance deployed from its image). Point
// this at the ARN of one to run the lifecycle.
const activatedApplianceArn = process.env.AWS_TEST_BACKUP_APPLIANCE_ARN;

// Without one, the service refuses the registration. This runs everywhere and
// pins the typed error the lifecycle below is gated on.
test.provider(
  "a resource provider cannot be registered on an appliance that is not activated",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      yield* expectDeployFails(
        stack.deploy(
          Effect.gen(function* () {
            const appliance = yield* PendingAppliance("ProbeAppliance");
            const share = yield* ResourceProvider("ProbeShare", {
              applianceArn: appliance.applianceArn,
              source: { nasShare: { sharePath: "10.0.0.5:/exports/home", protocol: "NFS_4_1" } },
              targetDefaults: { nasFilesystem: { allowUnencryptedDataTransfer: false } },
            });
            return { arn: share.resourceProviderArn };
          }),
        ),
        [
          "ValidationException",
          "Appliance does not exist or is not in a valid state for the attempted action",
        ],
      );

      yield* stack.destroy();
    }),
  { tags, timeout: 180_000 },
);

test.provider.skipIf(!activatedApplianceArn)(
  "resource provider lifecycle: register a NAS share, update in place, destroy",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const deploy = (props: {
        allowUnencryptedDataTransfer: boolean;
        autoDeleteNotFoundTargetsAfterDays?: number;
        tags: Record<string, string>;
      }) =>
        stack.deploy(
          Effect.gen(function* () {
            const share = yield* ResourceProvider("LifecycleShare", {
              applianceArn: activatedApplianceArn!,
              source: { nasShare: { sharePath: "10.0.0.5:/exports/home", protocol: "NFS_4_1" } },
              targetDefaults: {
                nasFilesystem: {
                  allowUnencryptedDataTransfer: props.allowUnencryptedDataTransfer,
                },
              },
              targetTagsOnCreate: { backup: "daily" },
              autoDeleteNotFoundTargetsAfterDays: props.autoDeleteNotFoundTargetsAfterDays,
              tags: props.tags,
            });
            return {
              arn: share.resourceProviderArn,
              name: share.name,
              providerType: share.providerType,
            };
          }),
        );

      const created = yield* deploy({
        allowUnencryptedDataTransfer: false,
        tags: { env: "test" },
      });
      expect(created.arn).toContain(":resource-provider:");
      expect(created.providerType).toBe("NAS_SHARE");

      // Out-of-band verification via distilled.
      const observed = yield* external.getResourceProvider({ Arn: created.arn });
      expect(observed.Name).toBe(created.name);
      expect(observed.ApplianceArn).toBe(activatedApplianceArn);
      expect(observed.ProviderConfiguration.NasShare?.SharePath).toBe("10.0.0.5:/exports/home");
      expect(observed.TargetConfiguration.NasFilesystem?.AllowUnencryptedDataTransfer).toBe(false);
      expect(observed.TargetTagsOnCreate).toEqual({ backup: "daily" });
      const createdTags = yield* external.listTags({ ResourceArn: created.arn });
      expect(createdTags.Tags.env).toBe("test");
      expect(createdTags.Tags["alchemy::id"]).toBe("LifecycleShare");

      // Update in place — same ARN; the untouched source keeps its value.
      const updated = yield* deploy({
        allowUnencryptedDataTransfer: true,
        autoDeleteNotFoundTargetsAfterDays: 30,
        tags: { env: "test", team: "storage" },
      });
      expect(updated.arn).toBe(created.arn);
      const afterUpdate = yield* external.getResourceProvider({ Arn: created.arn });
      expect(afterUpdate.TargetConfiguration.NasFilesystem?.AllowUnencryptedDataTransfer).toBe(
        true,
      );
      expect(afterUpdate.AutoDeleteNotFoundTargetsAfterDays).toBe(30);
      expect(afterUpdate.ProviderConfiguration.NasShare?.Protocol).toBe("NFS_4_1");
      expect(afterUpdate.TargetTagsOnCreate).toEqual({ backup: "daily" });
      const updatedTags = yield* external.listTags({ ResourceArn: created.arn });
      expect(updatedTags.Tags.team).toBe("storage");

      yield* stack.destroy();
      const gone = yield* external.getResourceProvider({ Arn: created.arn }).pipe(
        Effect.map((provider) => provider.Status),
        Effect.catchTag("ResourceNotFoundException", () => Effect.succeed("GONE" as const)),
        Effect.repeat({
          schedule: Schedule.spaced("3 seconds"),
          until: (status) => status === "GONE",
          times: 15,
        }),
      );
      expect(gone).toBe("GONE");
    }),
  { tags, timeout: 180_000 },
);

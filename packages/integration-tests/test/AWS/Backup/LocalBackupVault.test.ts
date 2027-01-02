import * as AWS from "@alchemy.run/aws";
import { LocalBackupVault } from "@alchemy.run/aws/Backup/LocalBackupVault";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as backup from "@distilled.cloud/aws/backup";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
import { expectDeployFails } from "../../lookup.ts";
import { PendingAppliance } from "../BackupExternal/fixtures.ts";

const { test } = Test.make({ providers: AWS.providers() });

const tags = ["provider:aws", "provider:aws:backup", "live"];

// A local backup vault needs an appliance with an activated node, which takes
// appliance hardware (or an EC2 appliance deployed from its image). Point
// this at the ARN of one that has no local backup vault yet to run the
// lifecycle.
const activatedApplianceArn = process.env.AWS_TEST_BACKUP_APPLIANCE_ARN;

// AWS Backup reports a missing vault as AccessDeniedException, not
// ResourceNotFoundException.
const getVault = (name: string) =>
  backup
    .describeBackupVault({ BackupVaultName: name })
    .pipe(
      Effect.catchTag(["ResourceNotFoundException", "AccessDeniedException"], () =>
        Effect.succeed(undefined),
      ),
    );

// Without one, the service refuses the vault. This runs everywhere and pins
// the typed error the lifecycle below is gated on.
test.provider(
  "a local backup vault cannot be created for an appliance that is not activated",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      yield* expectDeployFails(
        stack.deploy(
          Effect.gen(function* () {
            const appliance = yield* PendingAppliance("ProbeAppliance");
            const key = yield* AWS.KMS.Key("ProbeKey", { deletionWindow: "7 days" });
            const vault = yield* LocalBackupVault("ProbeVault", {
              applianceArn: appliance.applianceArn,
              encryptionKeyArn: key.keyArn,
            });
            return { arn: vault.backupVaultArn };
          }),
        ),
        [
          "InvalidParameterValueException",
          "The specified appliance is not in a valid state to create a local backup vault",
        ],
      );

      yield* stack.destroy();
    }),
  { tags, timeout: 180_000 },
);

test.provider.skipIf(!activatedApplianceArn)(
  "local backup vault lifecycle: create, retag, destroy",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const deploy = (vaultTags: Record<string, string>) =>
        stack.deploy(
          Effect.gen(function* () {
            const key = yield* AWS.KMS.Key("VaultKey", { deletionWindow: "7 days" });
            const vault = yield* LocalBackupVault("LifecycleVault", {
              applianceArn: activatedApplianceArn!,
              encryptionKeyArn: key.keyArn,
              tags: vaultTags,
            });
            return {
              name: vault.backupVaultName,
              arn: vault.backupVaultArn,
              keyArn: key.keyArn,
            };
          }),
        );

      const created = yield* deploy({ env: "test" });
      expect(created.arn).toContain(`backup-vault:${created.name}`);

      // Out-of-band verification via distilled.
      const observed = yield* getVault(created.name);
      expect(observed?.VaultType).toBe("LOCAL_BACKUP_VAULT");
      expect(observed?.EncryptionKeyArn).toBe(created.keyArn);
      const createdTags = yield* backup.listTags({ ResourceArn: created.arn });
      expect(createdTags.Tags?.env?.pipe(Redacted.value)).toBe("test");
      expect(createdTags.Tags?.["alchemy::id"]?.pipe(Redacted.value)).toBe("LifecycleVault");

      // Tags change in place — same vault.
      const retagged = yield* deploy({ env: "test", team: "storage" });
      expect(retagged.arn).toBe(created.arn);
      const retaggedTags = yield* backup.listTags({ ResourceArn: created.arn });
      expect(retaggedTags.Tags?.team?.pipe(Redacted.value)).toBe("storage");

      yield* stack.destroy();
      expect(yield* getVault(created.name)).toBeUndefined();
    }),
  { tags, timeout: 180_000 },
);

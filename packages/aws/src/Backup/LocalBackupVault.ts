import * as backup from "@distilled.cloud/aws/backup";
import { Unowned } from "alchemy/AdoptPolicy";
import { isResolved } from "alchemy/Diff";
import { createPhysicalName } from "alchemy/PhysicalName";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import { createInternalTags, diffTags, hasAlchemyTags } from "alchemy/Tags";
import * as Effect from "effect/Effect";
import * as Schedule from "effect/Schedule";
import * as Stream from "effect/Stream";
import type { Providers } from "../Providers.ts";

export interface LocalBackupVaultProps {
  /**
   * Name of the local backup vault. Must be between 2 and 50 characters and
   * contain only letters, numbers, hyphens, and underscores. If omitted, a
   * unique name is generated from the app, stage, and logical ID.
   *
   * Changing the name replaces the vault.
   */
  backupVaultName?: string;
  /**
   * ARN of the backup appliance whose storage this vault represents. Each
   * appliance can have one local backup vault.
   *
   * Changing the appliance replaces the vault.
   */
  applianceArn: string;
  /**
   * ARN of the customer managed KMS key that encrypts the recovery points
   * stored on the appliance. A local backup vault cannot use an AWS-owned key.
   *
   * The encryption key is fixed at creation — changing it replaces the vault.
   */
  encryptionKeyArn: string;
  /**
   * Tags to apply to the vault. Merged with internal Alchemy tags.
   */
  tags?: Record<string, string>;
}

export interface LocalBackupVault extends Resource<
  "AWS.Backup.LocalBackupVault",
  LocalBackupVaultProps,
  {
    /**
     * Name of the local backup vault.
     */
    backupVaultName: string;
    /**
     * ARN of the local backup vault.
     */
    backupVaultArn: string;
  },
  never,
  Providers
> {}

/**
 * A local backup vault — the AWS-side handle for the backup storage on a
 * backup appliance that runs in your own environment. Its recovery points
 * stay on the appliance.
 *
 * Everything an appliance protects backs up to its local backup vault first.
 * A backup plan rule then copies each backup to its target `BackupVault`
 * unless told to keep it local. Each appliance has one local backup vault,
 * encrypted with a customer managed KMS key, and the appliance must be
 * activated before the vault can be created.
 *
 * ### Creating a Local Backup Vault
 * **Example:** A vault for an appliance
 * ```typescript
 * import * as AWS from "@alchemy.run/aws";
 *
 * const key = yield* AWS.KMS.Key("ApplianceBackups");
 *
 * const vault = yield* AWS.Backup.LocalBackupVault("OnPremBackups", {
 *   applianceArn: appliance.applianceArn,
 *   encryptionKeyArn: key.keyArn,
 * });
 * ```
 *
 * ### Copying Local Backups to AWS
 * **Example:** Keep a week on the appliance, a year in AWS
 * ```typescript
 * const cloud = yield* AWS.Backup.BackupVault("CloudCopies");
 *
 * const plan = yield* AWS.Backup.BackupPlan("OnPremPlan", {
 *   rules: [
 *     {
 *       ruleName: "Daily",
 *       targetBackupVaultName: cloud.backupVaultName,
 *       scheduleExpression: "cron(0 5 ? * * *)",
 *       lifecycle: { deleteAfter: "365 days" },
 *       localBackupConfiguration: { deleteAfter: "7 days" },
 *     },
 *   ],
 * });
 * ```
 *
 * @resource
 */
export const LocalBackupVault = Resource<LocalBackupVault>("AWS.Backup.LocalBackupVault");

export const LocalBackupVaultProvider = () =>
  Provider.effect(
    LocalBackupVault,
    Effect.gen(function* () {
      const createName = Effect.fn(function* (
        id: string,
        props: { backupVaultName?: string | undefined },
      ) {
        return props.backupVaultName ?? (yield* createPhysicalName({ id, maxLength: 50 }));
      });

      // AWS Backup hides a missing vault behind an AccessDeniedException
      // (with an empty message) rather than a ResourceNotFoundException.
      const describe = (name: string) =>
        backup
          .describeBackupVault({ BackupVaultName: name })
          .pipe(
            Effect.catchTag(
              ["ResourceNotFoundException", "AccessDeniedException"],
              () => Effect.undefined,
            ),
          );

      const readTags = (arn: string) =>
        backup.listTags({ ResourceArn: arn }).pipe(
          Effect.map(
            (response) =>
              Object.fromEntries(
                Object.entries(response.Tags ?? {}).filter(
                  (entry): entry is [string, string] => entry[1] !== undefined,
                ),
              ) as Record<string, string>,
          ),
          Effect.catchTag("ResourceNotFoundException", () =>
            Effect.succeed({} as Record<string, string>),
          ),
        );

      return LocalBackupVault.Provider.of({
        stables: ["backupVaultName", "backupVaultArn"],
        list: () =>
          backup.listBackupVaults.items({ ByVaultType: "LOCAL_BACKUP_VAULT" }).pipe(
            Stream.runCollect,
            Effect.map((vaults) =>
              Array.from(vaults).flatMap((vault) =>
                vault.BackupVaultName !== undefined && vault.BackupVaultArn !== undefined
                  ? [
                      {
                        backupVaultName: vault.BackupVaultName,
                        backupVaultArn: vault.BackupVaultArn,
                      },
                    ]
                  : [],
              ),
            ),
          ),
        read: Effect.fn(function* ({ id, olds, output }) {
          const name = output?.backupVaultName ?? (yield* createName(id, olds ?? {}));
          const found = yield* describe(name);
          if (!found?.BackupVaultArn) return undefined;
          const attrs = { backupVaultName: name, backupVaultArn: found.BackupVaultArn };
          const tags = yield* readTags(found.BackupVaultArn);
          return (yield* hasAlchemyTags(id, tags)) ? attrs : Unowned(attrs);
        }),
        diff: Effect.fn(function* ({ news, olds, output }) {
          if (!isResolved(news)) return undefined;
          if (
            (news.backupVaultName !== undefined &&
              news.backupVaultName !== output?.backupVaultName) ||
            olds.applianceArn !== news.applianceArn ||
            olds.encryptionKeyArn !== news.encryptionKeyArn
          ) {
            return { action: "replace" } as const;
          }
        }),
        reconcile: Effect.fn(function* ({ id, news, output, session }) {
          const name = output?.backupVaultName ?? (yield* createName(id, news));
          const internalTags = yield* createInternalTags(id);

          // OBSERVE — cloud state is authoritative; output is only an id cache.
          let backupVaultArn = (yield* describe(name))?.BackupVaultArn;

          // ENSURE — create if missing; tolerate an AlreadyExists race.
          if (backupVaultArn === undefined) {
            backupVaultArn = (yield* backup
              .createLocalBackupVault({
                BackupVaultName: name,
                ApplianceArn: news.applianceArn,
                EncryptionKeyArn: news.encryptionKeyArn,
                BackupVaultTags: { ...news.tags, ...internalTags },
              })
              .pipe(
                Effect.catchTag("AlreadyExistsException", () =>
                  backup.describeBackupVault({ BackupVaultName: name }),
                ),
              )).BackupVaultArn;
          }
          if (backupVaultArn === undefined) {
            // The create call always reports the ARN; re-read it otherwise.
            backupVaultArn = (yield* backup.describeBackupVault({ BackupVaultName: name }))
              .BackupVaultArn!;
          }

          // SYNC tags — diff against observed cloud tags.
          const { upsert, removed } = diffTags(yield* readTags(backupVaultArn), {
            ...news.tags,
            ...internalTags,
          });
          if (upsert.length > 0) {
            yield* backup.tagResource({
              ResourceArn: backupVaultArn,
              Tags: Object.fromEntries(upsert.map((tag) => [tag.Key, tag.Value])),
            });
          }
          if (removed.length > 0) {
            yield* backup.untagResource({ ResourceArn: backupVaultArn, TagKeyList: removed });
          }

          yield* session.note(backupVaultArn);
          return { backupVaultName: name, backupVaultArn };
        }),
        delete: Effect.fn(function* ({ output }) {
          // A missing vault deletes as AccessDeniedException, not
          // ResourceNotFoundException — both mean "already gone" here.
          yield* backup.deleteBackupVault({ BackupVaultName: output.backupVaultName }).pipe(
            Effect.catchTag(
              ["ResourceNotFoundException", "AccessDeniedException"],
              () => Effect.void,
            ),
            // The delete rejects with InvalidRequestException while the vault
            // still holds recovery points.
            Effect.retry({
              while: (e) => e._tag === "InvalidRequestException",
              schedule: Schedule.max([Schedule.fixed("3 seconds"), Schedule.recurs(10)]),
            }),
          );
        }),
      });
    }),
  );

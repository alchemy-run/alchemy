import type { Credentials } from "@distilled.cloud/aws/Credentials";
import * as glue from "@distilled.cloud/aws/glue";
import type { Region } from "@distilled.cloud/aws/Region";
import { isResolved } from "alchemy/Diff";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import type * as HttpClient from "effect/http/HttpClient";
import * as Schedule from "effect/Schedule";
import type { Providers } from "../Providers.ts";

/**
 * The operational data a Glue system table holds.
 */
export type SystemTableType = "GLUE_JOB_RUNS" | "GLUE_SESSIONS";

export interface SystemTableEncryption {
  /**
   * `SSE_S3` encrypts with keys Amazon S3 manages. `SSE_KMS` encrypts with
   * the KMS key in `kmsKeyArn`.
   */
  encryptionType: "SSE_S3" | "SSE_KMS";
  /**
   * The ARN of the KMS key. Required for `SSE_KMS`, and not allowed for
   * `SSE_S3`.
   */
  kmsKeyArn?: string;
}

export interface SystemTableProps {
  /**
   * Which system table to turn on: `GLUE_JOB_RUNS` for job runs or
   * `GLUE_SESSIONS` for interactive sessions. Each type is one table per
   * account and Region. Changing it replaces the resource.
   */
  type: SystemTableType;
  /**
   * How the system table is encrypted.
   * @default { encryptionType: "SSE_S3" }
   */
  encryptionConfiguration?: SystemTableEncryption;
}

export interface SystemTable extends Resource<
  "AWS.Glue.SystemTable",
  SystemTableProps,
  {
    /**
     * The system table type.
     */
    type: SystemTableType;
    /**
     * The status of the system table after reconciliation (`ACTIVE` once
     * Glue is publishing to it).
     */
    status: string;
    /**
     * The ARN of the Iceberg table in Amazon S3 Tables that holds the data.
     */
    tableArn: string | undefined;
    /**
     * Whether the system table was already turned on before this stack
     * first managed it. Destroy leaves such a table on.
     */
    priorEnabled: boolean;
  },
  never,
  Providers
> {}

/**
 * A Glue system table: an Apache Iceberg table in Amazon S3 Tables that
 * Glue keeps filled with the account's own operational data, such as job
 * runs or interactive sessions, so it can be queried like any other table.
 *
 * Each type is one setting per account and Region. Deploying the resource
 * turns the table on and waits until Glue is publishing to it. Destroying
 * it turns the table off, unless it was already on before the stack first
 * managed it.
 *
 * Glue owns the storage. It keeps the Iceberg table in an AWS-managed
 * `aws-glue` S3 table bucket, leaves it there when the system table is
 * turned off, and recreates it if it is deleted. Deleting the bucket itself
 * makes Glue refuse to turn any system table on for several minutes, so
 * destroy leaves the storage alone.
 *
 * ### Turning on a system table
 * **Example:** Publish Job Runs
 * ```typescript
 * import * as AWS from "@alchemy.run/aws";
 *
 * const jobRuns = yield* AWS.Glue.SystemTable("JobRuns", {
 *   type: "GLUE_JOB_RUNS",
 * });
 * ```
 *
 * **Example:** Encrypt with a KMS Key
 * ```typescript
 * const sessions = yield* AWS.Glue.SystemTable("Sessions", {
 *   type: "GLUE_SESSIONS",
 *   encryptionConfiguration: {
 *     encryptionType: "SSE_KMS",
 *     kmsKeyArn: key.keyArn,
 *   },
 * });
 * ```
 *
 * ### Reading the status at runtime
 * **Example:** Read the Table's Status from a Function
 * ```typescript
 * // init
 * const getSystemTable = yield* AWS.Glue.GetSystemTable(jobRuns);
 *
 * // runtime
 * const { Status, TableArn } = yield* getSystemTable();
 * ```
 *
 * @resource
 */
export const SystemTable = Resource<SystemTable>("AWS.Glue.SystemTable");

/**
 * Raised when Glue reports `FAILED` for a system table, or the table does
 * not become `ACTIVE` within the bounded wait.
 */
export class SystemTableProvisioningFailed extends Data.TaggedError(
  "SystemTableProvisioningFailed",
)<{
  message: string;
  type: string;
  status: string;
}> {}

type Requirements = Credentials | Region | HttpClient.HttpClient;

/** Statuses in which the table is on (publishing, or about to). */
const ON_STATES = ["ENABLED", "IN_PROGRESS", "ACTIVE"];

const isOn = (table: glue.GetSystemTableResponse) => ON_STATES.includes(table.Status ?? "");

/**
 * Poll the system table until it settles: `ACTIVE` when turning it on, or
 * no status when turning it off. Provisioning took about three seconds in
 * probing; the bound is defensive. Explicitly typed so the
 * conditional types of `Effect.repeat` never leak into the provider layer's
 * declaration emit.
 */
const awaitSettled = (
  type: string,
  settled: (table: glue.GetSystemTableResponse) => boolean,
): Effect.Effect<glue.GetSystemTableResponse, glue.GetSystemTableError, Requirements> =>
  glue.getSystemTable({ SystemTableType: type }).pipe(
    Effect.repeat({
      schedule: Schedule.max([Schedule.fixed("3 seconds"), Schedule.recurs(15)]),
      until: settled,
    }),
  );

/**
 * Whether the live encryption already matches the props. Glue reports no
 * encryption configuration for a table on the `SSE_S3` default.
 */
const matches = (observed: glue.GetSystemTableResponse, news: SystemTableProps) => {
  const encryption = news.encryptionConfiguration;
  if (encryption === undefined) return true;
  const live = observed.EncryptionConfiguration;
  return (
    (live?.EncryptionType ?? "SSE_S3") === encryption.encryptionType &&
    live?.KmsKeyArn === encryption.kmsKeyArn
  );
};

export const SystemTableProvider = () =>
  Provider.effect(
    SystemTable,
    Effect.gen(function* () {
      return SystemTable.Provider.of({
        // Account setting: deleting only turns it off, so nuke must not
        // toggle it.
        nuke: { singleton: true },
        stables: ["type", "priorEnabled"],
        // The setting is always present as account configuration, never a
        // discrete listable resource.
        list: () => Effect.succeed([]),
        read: Effect.fn(function* ({ olds, output }) {
          const type = output?.type ?? olds?.type;
          if (type === undefined) return undefined;
          const observed = yield* glue.getSystemTable({ SystemTableType: type });
          if (!isOn(observed)) return undefined;
          return {
            type,
            status: observed.Status!,
            tableArn: observed.TableArn,
            priorEnabled: output?.priorEnabled ?? true,
          };
        }),
        diff: Effect.fn(function* ({ news, olds }) {
          if (!isResolved(news)) return undefined;
          if (news.type !== olds.type) return { action: "replace" } as const;
        }),
        reconcile: Effect.fn(function* ({ news, output, session }) {
          const type = news.type;

          // 1. OBSERVE. Capture whether the table was on before this stack
          //    managed it exactly once, so destroy can leave it on.
          const observed = yield* glue.getSystemTable({ SystemTableType: type });
          const priorEnabled = output?.priorEnabled ?? isOn(observed);

          // 2. ENSURE + SYNC. ENABLE both turns the table on and applies
          //    the encryption, so one call covers a table that is off, one
          //    that failed, and one whose encryption drifted. Glue answers
          //    ConcurrentModificationException while its storage is still
          //    transitioning from an earlier change.
          if (!isOn(observed) || !matches(observed, news)) {
            yield* glue
              .updateSystemTable({
                SystemTableType: type,
                Action: "ENABLE",
                EncryptionConfiguration:
                  news.encryptionConfiguration === undefined
                    ? undefined
                    : {
                        EncryptionType: news.encryptionConfiguration.encryptionType,
                        KmsKeyArn: news.encryptionConfiguration.kmsKeyArn,
                      },
              })
              .pipe(
                Effect.retry({
                  while: (e) => e._tag === "ConcurrentModificationException",
                  schedule: Schedule.max([Schedule.fixed("5 seconds"), Schedule.recurs(9)]),
                }),
              );
          }

          // 3. RETURN once Glue is publishing to the table. A table that
          //    failed before keeps reporting FAILED for a moment after
          //    ENABLE, so only ACTIVE ends the wait.
          const settled = yield* awaitSettled(type, (table) => table.Status === "ACTIVE");
          if (settled.Status !== "ACTIVE") {
            return yield* new SystemTableProvisioningFailed({
              message: `system table ${type} did not become ACTIVE (status: ${settled.Status ?? "none"}${
                settled.StatusDetails ? `, ${settled.StatusDetails}` : ""
              })`,
              type,
              status: settled.Status ?? "none",
            });
          }
          yield* session.note(`system table ${type} ACTIVE`);
          return {
            type,
            status: settled.Status,
            tableArn: settled.TableArn,
            priorEnabled,
          };
        }),
        delete: Effect.fn(function* ({ output, session }) {
          // A table that was already on before this stack managed it stays
          // on.
          if (output.priorEnabled) return;
          // Any status, FAILED included, means the setting is still there;
          // a table that is off reports none.
          const observed = yield* glue.getSystemTable({ SystemTableType: output.type });
          if (observed.Status === undefined) return;
          yield* glue.updateSystemTable({ SystemTableType: output.type, Action: "DISABLE" }).pipe(
            Effect.retry({
              while: (e) => e._tag === "ConcurrentModificationException",
              schedule: Schedule.max([Schedule.fixed("5 seconds"), Schedule.recurs(9)]),
            }),
          );
          yield* awaitSettled(output.type, (table) => table.Status === undefined);
          yield* session.note(`system table ${output.type} turned off`);
        }),
      });
    }),
  );

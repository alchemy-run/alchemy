import * as Planetscale from "@alchemy.run/planetscale";
import { describe, expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as ps from "@distilled.cloud/planetscale";
import * as Drift from "alchemy/Drift";
import * as Output from "alchemy/Output";
import * as Cause from "effect/Cause";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Schedule from "effect/Schedule";
import { expectFound } from "./lookup.ts";

const { test } = Test.make({ providers: Planetscale.providers() });

describe.skipIf(!process.env.PLANETSCALE_TEST)(
  "BackupPolicy",
  { tags: ["provider:planetscale", "provider:planetscale:backuppolicy", "live"] },
  () => {
    test.provider(
      "Postgres database: create, idempotent plan, update in place, reconcile drift, lookup, and destroy",
      (stack) =>
        Effect.gen(function* () {
          yield* stack.destroy();

          interface PolicyConfig {
            name?: string;
            target?: Planetscale.BackupPolicyTarget;
            frequencyValue: number;
            frequencyUnit: Planetscale.BackupPolicyFrequencyUnit;
            retentionValue: number;
            retentionUnit: Planetscale.BackupPolicyRetentionUnit;
            scheduleTime?: string;
            scheduleDay?: number;
            scheduleWeek?: number;
          }

          const program = (config: PolicyConfig) =>
            Effect.gen(function* () {
              const database = yield* Planetscale.PostgresDatabase("Database", {
                clusterSize: "PS_10",
              });
              const policy = yield* Planetscale.BackupPolicy("Policy", {
                database,
                ...config,
              });
              return { database, policy };
            });

          const initialConfig: PolicyConfig = {
            target: "production",
            frequencyValue: 1,
            frequencyUnit: "day",
            retentionValue: 7,
            retentionUnit: "day",
            scheduleTime: "02:00",
          };

          // Create
          const { database, policy: first } = yield* stack.deploy(program(initialConfig));
          const { organization } = database;
          expect(first).toMatchObject({
            id: expect.any(String),
            organization,
            database: database.name,
            name: expect.any(String),
            displayName: expect.any(String),
            target: "production",
            frequencyValue: 1,
            frequencyUnit: "day",
            retentionValue: 7,
            retentionUnit: "day",
            scheduleTime: "02:00",
            required: false,
          });

          const liveInitial = yield* ps.getBackupPolicy({
            organization,
            database: database.name,
            id: first.id,
          });
          expect(liveInitial).toMatchObject({
            id: first.id,
            name: first.name,
            target: "production",
            frequency_value: 1,
            frequency_unit: "day",
            retention_value: 7,
            retention_unit: "day",
            schedule_time: "02:00",
            required: false,
          });

          // Idempotent plan & redeploy
          const steadyPlan = yield* stack.plan(program(initialConfig));
          expect(steadyPlan.resources.Policy?.action).toBe("noop");

          const { policy: redeployed } = yield* stack.deploy(program(initialConfig));
          expect(redeployed.id).toBe(first.id);

          // Lookup by ID and by name
          yield* expectFound(
            Planetscale.BackupPolicy.lookup({ database: database.name, id: first.id }),
            first,
            { ignore: ["lastRanAt", "nextRunAt"] },
          );
          yield* expectFound(
            Planetscale.BackupPolicy.lookup({ database: database.name, name: first.name }),
            first,
            { ignore: ["lastRanAt", "nextRunAt"] },
          );

          // In-place update: change frequency, retention, and schedule
          const updatedConfig: PolicyConfig = {
            target: "production",
            frequencyValue: 1,
            frequencyUnit: "week",
            retentionValue: 4,
            retentionUnit: "week",
            scheduleTime: "04:00",
            scheduleDay: 1,
          };
          const { policy: updated } = yield* stack.deploy(program(updatedConfig));
          expect(updated.id).toBe(first.id);
          expect(updated).toMatchObject({
            frequencyValue: 1,
            frequencyUnit: "week",
            retentionValue: 4,
            retentionUnit: "week",
            scheduleTime: "04:00",
            scheduleDay: 1,
          });

          const liveUpdated = yield* ps.getBackupPolicy({
            organization,
            database: database.name,
            id: updated.id,
          });
          expect(liveUpdated).toMatchObject({
            frequency_value: 1,
            frequency_unit: "week",
            retention_value: 4,
            retention_unit: "week",
            schedule_time: "04:00",
            schedule_day: 1,
          });

          // Out-of-band drift detection and reconciliation
          yield* ps.updateBackupPolicy({
            organization,
            database: database.name,
            id: updated.id,
            retention_value: 2,
            retention_unit: "week",
            schedule_time: "05:00",
          });

          const detected = yield* Drift.detect({ name: stack.name, stage: stack.stage }).pipe(
            Effect.provide(stack.state),
          );
          expect(detected.resources.Policy?.action).toBe("drifted");

          const repaired = yield* Drift.repair(
            { name: stack.name, stage: stack.stage },
            { only: ["Policy"] },
          ).pipe(Effect.provide(stack.state));
          expect(repaired.resources.Policy?.action).toBe("repaired");

          const liveRepaired = yield* ps.getBackupPolicy({
            organization,
            database: database.name,
            id: updated.id,
          });
          expect(liveRepaired).toMatchObject({
            retention_value: 4,
            retention_unit: "week",
            schedule_time: "04:00",
            schedule_day: 1,
          });

          // Out-of-band deletion recovery
          yield* ps.deleteBackupPolicy({
            organization,
            database: database.name,
            id: updated.id,
          });
          const recreated = yield* Drift.repair(
            { name: stack.name, stage: stack.stage },
            { only: ["Policy"] },
          ).pipe(Effect.provide(stack.state));
          expect(recreated.resources.Policy?.action).toBe("recreated");
          const recreatedId = (recreated.resources.Policy?.attr as { id: string }).id;
          expect(recreatedId).not.toBe(updated.id);
          expect(yield* exists(organization, database.name, recreatedId)).toBe(true);

          // Destroy and verify gone
          yield* stack.destroy();
          expect(yield* exists(organization, database.name, recreatedId)).toBe(false);
          yield* waitForDatabaseToBeDeleted(database.name, organization);
        }),
      { timeout: 1_200_000 },
    );

    test.provider(
      "MySQL database: create, update in place, lookup, and destroy",
      (stack) =>
        Effect.gen(function* () {
          yield* stack.destroy();

          const program = (props: {
            target?: Planetscale.BackupPolicyTarget;
            retentionValue: number;
            retentionUnit: Planetscale.BackupPolicyRetentionUnit;
            frequencyValue: number;
            frequencyUnit: Planetscale.BackupPolicyFrequencyUnit;
            scheduleTime?: string;
          }) =>
            Effect.gen(function* () {
              const database = yield* Planetscale.MySQLDatabase("Database", {
                clusterSize: "PS_10",
              });
              const policy = yield* Planetscale.BackupPolicy("Policy", {
                database,
                ...props,
              });
              return { database, policy };
            });

          const { database, policy: first } = yield* stack.deploy(
            program({
              target: "development",
              frequencyValue: 1,
              frequencyUnit: "day",
              retentionValue: 3,
              retentionUnit: "day",
              scheduleTime: "01:00",
            }),
          );
          const { organization } = database;
          expect(first).toMatchObject({
            id: expect.any(String),
            organization,
            database: database.name,
            target: "development",
            frequencyValue: 1,
            frequencyUnit: "day",
            retentionValue: 3,
            retentionUnit: "day",
            scheduleTime: "01:00",
            required: false,
          });

          const live = yield* ps.getBackupPolicy({
            organization,
            database: database.name,
            id: first.id,
          });
          expect(live.target).toBe("development");
          expect(live.retention_value).toBe(3);

          // Idempotent plan
          const steadyPlan = yield* stack.plan(
            program({
              target: "development",
              frequencyValue: 1,
              frequencyUnit: "day",
              retentionValue: 3,
              retentionUnit: "day",
              scheduleTime: "01:00",
            }),
          );
          expect(steadyPlan.resources.Policy?.action).toBe("noop");

          // Lookup by ID and by name
          yield* expectFound(
            Planetscale.BackupPolicy.lookup({ database: database.name, id: first.id }),
            first,
            { ignore: ["lastRanAt", "nextRunAt"] },
          );
          yield* expectFound(
            Planetscale.BackupPolicy.lookup({ database: database.name, name: first.name }),
            first,
            { ignore: ["lastRanAt", "nextRunAt"] },
          );

          // In-place update: switch target and extend retention
          const { policy: updated } = yield* stack.deploy(
            program({
              target: "production",
              frequencyValue: 1,
              frequencyUnit: "day",
              retentionValue: 14,
              retentionUnit: "day",
              scheduleTime: "03:00",
            }),
          );
          expect(updated.id).toBe(first.id);
          expect(updated).toMatchObject({
            target: "production",
            retentionValue: 14,
            retentionUnit: "day",
            scheduleTime: "03:00",
          });

          const liveUpdated = yield* ps.getBackupPolicy({
            organization,
            database: database.name,
            id: updated.id,
          });
          expect(liveUpdated).toMatchObject({
            target: "production",
            retention_value: 14,
            retention_unit: "day",
            schedule_time: "03:00",
          });

          // Destroy and verify gone
          yield* stack.destroy();
          expect(yield* exists(organization, database.name, updated.id)).toBe(false);
          yield* waitForDatabaseToBeDeleted(database.name, organization);
        }),
      { timeout: 1_200_000 },
    );

    test.provider("lookup of a missing backup policy fails the plan", (stack) =>
      Effect.gen(function* () {
        yield* stack.destroy();
        const lookups = {
          ById: Planetscale.BackupPolicy.lookup({
            database: "alchemy-missing-db",
            id: "alchemy-missing-policy",
          }),
          ByName: Planetscale.BackupPolicy.lookup({
            database: "alchemy-missing-db",
            name: "alchemy-missing-policy",
          }),
        } as unknown as Record<string, Output.Output<unknown>>;

        const mismatches: Record<string, string> = {};
        for (const [id, lookup] of Object.entries(lookups)) {
          const exit = yield* Effect.exit(
            stack.plan(
              Planetscale.MySQLDatabase(id, {
                clusterSize: "PS_10",
                migrationTableName: Output.interpolate`${lookup}`,
              }),
            ),
          );
          const pretty = Exit.isFailure(exit) ? Cause.pretty(exit.cause) : "plan succeeded";
          if (!pretty.includes("LookupNotFoundError")) {
            mismatches[id] = pretty.split("\n")[0]!.slice(0, 300);
          }
        }
        expect(mismatches).toEqual({});
      }),
    );
  },
);

const exists = (organization: string, database: string, id: string) =>
  ps.getBackupPolicy({ organization, database, id }).pipe(
    Effect.as(true),
    Effect.catchTag("NotFound", () => Effect.succeed(false)),
  );

const waitForDatabaseToBeDeleted = Effect.fn(function* (database: string, organization: string) {
  yield* ps.getDatabase({ organization, database }).pipe(
    Effect.flatMap(() => Effect.fail(new DatabaseStillExists())),
    Effect.retry({
      while: (e) => e._tag === "DatabaseStillExists",
      schedule: Schedule.max([Schedule.spaced("5 seconds"), Schedule.recurs(60)]),
    }),
    Effect.catchTag("NotFound", () => Effect.void),
  );
});

class DatabaseStillExists extends Data.TaggedError("DatabaseStillExists") {}

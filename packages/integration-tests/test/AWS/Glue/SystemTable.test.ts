import * as AWS from "@alchemy.run/aws";
import { describe, expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as glue from "@distilled.cloud/aws/glue";
import * as s3tables from "@distilled.cloud/aws/s3tables";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";

const { test } = Test.make({ providers: AWS.providers() });

// The Bindings suite owns GLUE_SESSIONS; this suite owns GLUE_JOB_RUNS, so
// the two never toggle the same account setting.
const TYPE = "GLUE_JOB_RUNS";

const readTable = glue.getSystemTable({ SystemTableType: TYPE });

/** The Iceberg table behind a system table, looked up in S3 Tables by ARN. */
const findStorage = (tableArn: string) =>
  s3tables.listTables.items({ tableBucketARN: tableArn.replace(/\/table\/.*$/, "") }).pipe(
    Stream.filter((table) => table.tableARN === tableArn),
    Stream.runHead,
    Effect.catchTag("NotFoundException", () => Effect.succeed(Option.none())),
  );

describe("AWS.Glue.SystemTable", { tags: ["provider:aws", "provider:aws:glue", "live"] }, () => {
  test.provider(
    "turns the table on, is a no-op when unchanged, and turns it off on destroy",
    (stack) =>
      Effect.gen(function* () {
        yield* stack.destroy();
        // The lifecycle below asserts a table this stack turned on, so it
        // needs the setting to start off.
        expect((yield* readTable).Status).toBeUndefined();

        const program = Effect.gen(function* () {
          const table = yield* AWS.Glue.SystemTable("JobRuns", { type: TYPE });
          return {
            type: table.type,
            status: table.status,
            tableArn: table.tableArn,
            priorEnabled: table.priorEnabled,
          };
        });

        const created = yield* stack.deploy(program);
        expect(created).toMatchObject({ type: TYPE, status: "ACTIVE", priorEnabled: false });
        expect(created.tableArn).toContain(":bucket/aws-glue/table/");

        // Out of band: Glue reports the table active, and it exists in S3
        // Tables as a table Glue manages.
        const observed = yield* readTable;
        expect(observed.Status).toBe("ACTIVE");
        expect(observed.TableArn).toBe(created.tableArn);
        const storage = yield* findStorage(created.tableArn!);
        expect(Option.map(storage, (table) => table.managedByService)).toEqual(
          Option.some("glue.amazonaws.com"),
        );

        const unchanged = yield* stack.plan(program);
        expect(unchanged.resources.JobRuns?.action).toBe("noop");

        // Destroy turns the table off. Glue keeps the storage: it owns the
        // `aws-glue` table bucket and recreates the table if it is deleted.
        yield* stack.destroy();
        expect((yield* readTable).Status).toBeUndefined();
      }),
    { timeout: 240_000, exclusive: "aws:glue-system-table-job-runs" },
  );
});

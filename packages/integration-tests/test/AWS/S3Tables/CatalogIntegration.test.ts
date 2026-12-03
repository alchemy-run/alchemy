import * as AWS from "@alchemy.run/aws";
import { Database } from "@alchemy.run/aws/Glue";
import * as S3 from "@alchemy.run/aws/S3";
import { CatalogIntegration, Namespace, Table, TableBucket } from "@alchemy.run/aws/S3Tables";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as athena from "@distilled.cloud/aws/athena";
import * as glue from "@distilled.cloud/aws/glue";
import * as Output from "alchemy/Output";
import * as RemovalPolicy from "alchemy/RemovalPolicy";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as Schedule from "effect/Schedule";

const { test } = Test.make({ providers: AWS.providers() });

const getCatalog = glue.getCatalog({ CatalogId: "s3tablescatalog" }).pipe(
  Effect.map((response) => response.Catalog),
  Effect.catchTag("EntityNotFoundException", () => Effect.succeed(undefined)),
);

test.provider(
  "turns the integration on, shares it, and leaves it on",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const program = CatalogIntegration("Catalog");
      const created = yield* stack.deploy(program);
      expect(created.catalogName).toBe("s3tablescatalog");
      expect(created.catalogArn).toMatch(/:catalog\/s3tablescatalog$/);
      expect(created.accessControl).toBe("iam");

      const observed = yield* getCatalog;
      expect(observed?.FederatedCatalog?.ConnectionName).toBe("aws:s3tables");
      expect(observed?.FederatedCatalog?.Identifier).toMatch(/^arn:aws:s3tables:.*:bucket\/\*$/);

      const unchanged = yield* stack.plan(program);
      expect(unchanged.resources.Catalog?.action).toBe("noop");

      // A second declaration shares the one integration there is.
      const shared = yield* stack.deploy(
        Effect.gen(function* () {
          const first = yield* CatalogIntegration("Catalog");
          const second = yield* CatalogIntegration("Again");
          return { first, second };
        }),
      );
      expect(shared.second.catalogArn).toBe(created.catalogArn);

      // Destroying the stack leaves the account's integration on.
      yield* stack.destroy();
      expect((yield* getCatalog)?.Name).toBe("s3tablescatalog");
    }),
  {
    tags: ["provider:aws", "provider:aws:s3tables", "live"],
    exclusive: "aws:s3tables-catalog",
    timeout: 120_000,
  },
);

class QueryFailed extends Data.TaggedError("QueryFailed")<{
  readonly state: string | undefined;
  readonly reason: string | undefined;
}> {}

/** Run a query in Athena as whoever runs the test, and give back its rows. */
const query = Effect.fn(function* (sql: string, outputLocation: string, database?: string) {
  const { QueryExecutionId } = yield* athena.startQueryExecution({
    QueryString: sql,
    QueryExecutionContext: database === undefined ? undefined : { Database: database },
    ResultConfiguration: { OutputLocation: outputLocation },
  });
  const execution = yield* athena.getQueryExecution({ QueryExecutionId: QueryExecutionId! }).pipe(
    Effect.map((response) => response.QueryExecution?.Status),
    Effect.repeat({
      schedule: Schedule.spaced("1 second"),
      until: (status) =>
        status?.State === "SUCCEEDED" ||
        status?.State === "FAILED" ||
        status?.State === "CANCELLED",
      times: 60,
    }),
  );
  if (execution?.State !== "SUCCEEDED") {
    return yield* new QueryFailed({
      state: execution?.State,
      reason: execution?.StateChangeReason,
    });
  }
  const results = yield* athena.getQueryResults({ QueryExecutionId: QueryExecutionId! });
  return (results.ResultSet?.Rows ?? []).map((row) =>
    (row.Data ?? []).map((cell) => cell.VarCharValue ?? ""),
  );
});

test.provider(
  "Athena reads a table bucket's table through the catalog, and views it through a link",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const program = Effect.gen(function* () {
        yield* CatalogIntegration("Catalog");
        const results = yield* S3.Bucket("Results", { forceDestroy: true });
        // The engine names the bucket: S3 keeps a deleted table bucket's
        // name blocked for several minutes.
        const bucket = yield* TableBucket("Lake", {});
        const namespace = yield* Namespace("Bank", {
          tableBucket: bucket.tableBucketArn,
          namespace: "bank",
        });
        const table = yield* Table("Accounts", {
          tableBucket: bucket.tableBucketArn,
          namespace: namespace.namespace,
          name: "accounts",
          schema: {
            fields: [
              { name: "id", type: "string", required: true },
              { name: "balance", type: "long" },
            ],
          },
        });
        // Athena makes no view over another catalog: a link names the
        // namespace in the default one.
        const { accountId } = yield* AWS.AWSEnvironment.current;
        const link = yield* Database("Link", {
          targetDatabase: {
            catalogId: Output.interpolate`${accountId}:s3tablescatalog/${bucket.name}`,
            databaseName: namespace.namespace,
          },
        });
        const views = yield* Database("Views", {});
        return {
          bucketName: bucket.name,
          table: table.name,
          results: results.bucketName,
          link: link.databaseName,
          views: views.databaseName,
        };
      });
      const deployed = yield* stack.deploy(program);
      const output = `s3://${deployed.results}/`;

      // A new table bucket takes a moment to appear under the catalog.
      const rows = yield* query(
        `SELECT count(*) AS n FROM "s3tablescatalog/${deployed.bucketName}"."bank"."${deployed.table}"`,
        output,
      ).pipe(
        Effect.retry({
          while: (e) => e._tag === "QueryFailed",
          schedule: Schedule.spaced("3 seconds"),
          times: 10,
        }),
      );
      expect(rows).toEqual([["n"], ["0"]]);

      const linked = yield* glue.getDatabase({ Name: deployed.link });
      expect(linked.Database?.TargetDatabase?.DatabaseName).toBe("bank");
      expect(linked.Database?.TargetDatabase?.CatalogId).toMatch(
        new RegExp(`:s3tablescatalog/${deployed.bucketName}$`),
      );
      const unchanged = yield* stack.plan(program);
      expect(unchanged.resources.Link?.action).toBe("noop");

      yield* query(
        `CREATE OR REPLACE VIEW "rich" AS SELECT "id" FROM "${deployed.link}"."${deployed.table}" WHERE "balance" > 100`,
        output,
        deployed.views,
      );
      expect(yield* query(`SELECT count(*) AS n FROM "rich"`, output, deployed.views)).toEqual([
        ["n"],
        ["0"],
      ]);
      yield* query(`DROP VIEW "rich"`, output, deployed.views);

      yield* stack.destroy();
    }),
  {
    tags: ["provider:aws", "provider:aws:s3tables", "provider:aws:athena", "live"],
    exclusive: "aws:s3tables-catalog",
    timeout: 180_000,
  },
);

test.provider(
  "is removed with the stack when declared to be",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const created = yield* stack.deploy(
        CatalogIntegration("Catalog").pipe(RemovalPolicy.destroy()),
      );
      expect(created.catalogName).toBe("s3tablescatalog");

      yield* stack.destroy();
      expect(yield* getCatalog).toBeUndefined();

      // Left on for the suites that query through it.
      yield* stack.deploy(CatalogIntegration("Catalog"));
      yield* stack.destroy();
      expect((yield* getCatalog)?.Name).toBe("s3tablescatalog");
    }),
  {
    tags: ["provider:aws", "provider:aws:s3tables", "live"],
    exclusive: "aws:s3tables-catalog",
    timeout: 120_000,
  },
);

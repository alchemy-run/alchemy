import * as data from "@distilled.cloud/aws/redshift-data";
import * as Output from "alchemy/Output";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schedule from "effect/Schedule";
import * as AWSBindings from "../AWSBindings.ts";
import type { Cluster } from "../Redshift/Cluster.ts";
import type { Workgroup } from "../RedshiftServerless/Workgroup.ts";
import {
  RedshiftStatementFailed,
  Statements,
  type BatchExecuteStatementRequest,
  type DescribeTableRequest,
  type ExecuteStatementRequest,
  type ListDatabasesRequest,
  type ListSchemasRequest,
  type ListStatementsRequest,
  type ListTablesRequest,
  type StatementsClient,
  type StatementsOptions,
} from "./Statements.ts";

/** Statement statuses that mean the run is over. */
const isTerminal = (status: string | undefined): boolean =>
  status === "FINISHED" || status === "FAILED" || status === "ABORTED";

export const StatementsHttp = Layer.effect(
  Statements,
  Effect.gen(function* () {
    const bind = yield* AWSBindings.Bind;
    const executeStatement = yield* AWSBindings.withCredentials(data.executeStatement);
    const batchExecuteStatement = yield* AWSBindings.withCredentials(data.batchExecuteStatement);
    const describeStatement = yield* AWSBindings.withCredentials(data.describeStatement);
    const cancelStatement = yield* AWSBindings.withCredentials(data.cancelStatement);
    const getStatementResult = yield* AWSBindings.withCredentials(data.getStatementResult);
    const getStatementResultV2 = yield* AWSBindings.withCredentials(data.getStatementResultV2);
    const describeTableOp = yield* AWSBindings.withCredentials(data.describeTable);
    const listDatabasesOp = yield* AWSBindings.withCredentials(data.listDatabases);
    const listSchemasOp = yield* AWSBindings.withCredentials(data.listSchemas);
    const listTablesOp = yield* AWSBindings.withCredentials(data.listTables);
    const listStatementsOp = yield* AWSBindings.withCredentials(data.listStatements);

    return Effect.fn(function* (target: Workgroup | Cluster, options: StatementsOptions = {}) {
      const workgroup = target.Type === "AWS.Redshift.Cluster" ? undefined : (target as Workgroup);
      const cluster = target.Type === "AWS.Redshift.Cluster" ? (target as Cluster) : undefined;
      const workgroupName = workgroup === undefined ? undefined : yield* workgroup.workgroupName;
      const clusterIdentifier =
        cluster === undefined ? undefined : yield* cluster.clusterIdentifier;
      const clusterDatabase = cluster === undefined ? undefined : yield* cluster.dbName;
      const targetArn = workgroup?.workgroupArn ?? cluster!.clusterArn;
      if (!globalThis.__ALCHEMY_RUNTIME__) {
        // `arn:aws:redshift:{region}:{acct}`: the base of the dbname and
        // dbuser ARNs that scope a cluster's temporary credentials.
        const arnBase =
          cluster === undefined
            ? undefined
            : Output.map(cluster.clusterArn, (arn) => arn.slice(0, arn.lastIndexOf(":cluster:")));
        const dbNameArn =
          cluster === undefined
            ? undefined
            : Output.interpolate`${arnBase!}:dbname:${cluster.clusterIdentifier}/${options.database ?? cluster.dbName}`;
        yield* bind`AWS.RedshiftData.Statements(${target})`({
          policyStatements: [
            {
              // Data API actions scoped to the workgroup or cluster (submit
              // statements and read database metadata through it).
              Effect: "Allow",
              Action: [
                "redshift-data:ExecuteStatement",
                "redshift-data:BatchExecuteStatement",
                "redshift-data:DescribeTable",
                "redshift-data:ListDatabases",
                "redshift-data:ListSchemas",
                "redshift-data:ListTables",
              ],
              Resource: [targetArn],
            },
            {
              // Statement-scoped actions are authorized per-statement
              // (owner condition), not by ARN.
              Effect: "Allow",
              Action: [
                "redshift-data:DescribeStatement",
                "redshift-data:GetStatementResult",
                "redshift-data:GetStatementResultV2",
                "redshift-data:CancelStatement",
                "redshift-data:ListStatements",
              ],
              Resource: ["*"],
            },
            // IAM temporary-credential auth (used when no SecretArn is supplied).
            ...(cluster === undefined
              ? [
                  {
                    Effect: "Allow" as const,
                    Action: ["redshift-serverless:GetCredentials"],
                    Resource: [targetArn],
                  },
                ]
              : options.dbUser !== undefined
                ? [
                    {
                      Effect: "Allow" as const,
                      Action: ["redshift:GetClusterCredentials"],
                      Resource: [
                        Output.interpolate`${arnBase!}:dbuser:${cluster.clusterIdentifier}/${options.dbUser}`,
                        dbNameArn!,
                      ],
                    },
                  ]
                : [
                    {
                      Effect: "Allow" as const,
                      Action: ["redshift:GetClusterCredentialsWithIAM"],
                      Resource: [dbNameArn!],
                    },
                  ]),
            ...(options.secretArn
              ? [
                  {
                    Effect: "Allow" as const,
                    Action: ["secretsmanager:GetSecretValue", "secretsmanager:DescribeSecret"],
                    Resource: [options.secretArn],
                  },
                ]
              : []),
          ],
        });
      }

      // The workgroup or cluster every request names.
      const where = Effect.gen(function* () {
        return {
          WorkgroupName: workgroupName === undefined ? undefined : yield* workgroupName,
          ClusterIdentifier: clusterIdentifier === undefined ? undefined : yield* clusterIdentifier,
        };
      });
      const pinned = Effect.gen(function* () {
        return {
          ...(yield* where),
          Database:
            options.database ?? (clusterDatabase === undefined ? "dev" : yield* clusterDatabase),
          SecretArn: options.secretArn,
          DbUser: options.dbUser,
        };
      });

      const execute = Effect.fn(`AWS.RedshiftData.Statements.execute(${target.LogicalId})`)(
        function* (request: ExecuteStatementRequest) {
          return yield* executeStatement({
            ...request,
            ...(yield* pinned),
          });
        },
      );

      const executeBatch = Effect.fn(
        `AWS.RedshiftData.Statements.executeBatch(${target.LogicalId})`,
      )(function* (request: BatchExecuteStatementRequest) {
        return yield* batchExecuteStatement({
          ...request,
          ...(yield* pinned),
        });
      });

      const describe = Effect.fn(`AWS.RedshiftData.Statements.describe(${target.LogicalId})`)(
        function* (id: string) {
          return yield* describeStatement({ Id: id });
        },
      );

      const cancel = Effect.fn(`AWS.RedshiftData.Statements.cancel(${target.LogicalId})`)(
        function* (id: string) {
          return yield* cancelStatement({ Id: id });
        },
      );

      const getResult = Effect.fn(`AWS.RedshiftData.Statements.getResult(${target.LogicalId})`)(
        function* (id: string, nextToken?: string) {
          return yield* getStatementResult({ Id: id, NextToken: nextToken });
        },
      );

      const getResultV2 = Effect.fn(`AWS.RedshiftData.Statements.getResultV2(${target.LogicalId})`)(
        function* (id: string, nextToken?: string) {
          return yield* getStatementResultV2({ Id: id, NextToken: nextToken });
        },
      );

      const describeTable = Effect.fn(
        `AWS.RedshiftData.Statements.describeTable(${target.LogicalId})`,
      )(function* (request: DescribeTableRequest) {
        return yield* describeTableOp({
          ...request,
          ...(yield* pinned),
        });
      });

      const listDatabases = Effect.fn(
        `AWS.RedshiftData.Statements.listDatabases(${target.LogicalId})`,
      )(function* (request: ListDatabasesRequest = {}) {
        return yield* listDatabasesOp({
          ...request,
          ...(yield* pinned),
        });
      });

      const listSchemas = Effect.fn(`AWS.RedshiftData.Statements.listSchemas(${target.LogicalId})`)(
        function* (request: ListSchemasRequest = {}) {
          return yield* listSchemasOp({
            ...request,
            ...(yield* pinned),
          });
        },
      );

      const listTables = Effect.fn(`AWS.RedshiftData.Statements.listTables(${target.LogicalId})`)(
        function* (request: ListTablesRequest = {}) {
          return yield* listTablesOp({
            ...request,
            ...(yield* pinned),
          });
        },
      );

      const listStatements = Effect.fn(
        `AWS.RedshiftData.Statements.listStatements(${target.LogicalId})`,
      )(function* (request: ListStatementsRequest = {}) {
        return yield* listStatementsOp({
          ...request,
          ...(yield* where),
        });
      });

      const query = Effect.fn(`AWS.RedshiftData.Statements.query(${target.LogicalId})`)(function* (
        sql: string,
        parameters?: data.SqlParameter[],
      ) {
        const submitted = yield* execute({ Sql: sql, Parameters: parameters });
        const id = submitted.Id!;
        // Poll until the statement reaches a terminal status. Redshift
        // Serverless typically finishes simple statements in a few seconds;
        // budget ~2.5 min (30 * 5s).
        const described = yield* describe(id).pipe(
          Effect.repeat({
            schedule: Schedule.spaced("5 seconds"),
            until: (r) => isTerminal(r.Status),
            times: 30,
          }),
        );
        if (described.Status !== "FINISHED") {
          return yield* new RedshiftStatementFailed({
            statementId: id,
            status: described.Status ?? "UNKNOWN",
            error: described.Error,
          });
        }
        return yield* getResult(id);
      });

      return {
        execute,
        executeBatch,
        describe,
        cancel,
        getResult,
        getResultV2,
        describeTable,
        listDatabases,
        listSchemas,
        listTables,
        listStatements,
        query,
      } satisfies StatementsClient;
    });
  }),
);

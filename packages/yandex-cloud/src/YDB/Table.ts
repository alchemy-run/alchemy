import * as dynamodb from "@distilled.cloud/aws/dynamodb";
import * as AwsCompatible from "@distilled.cloud/yandex-cloud/AwsCompatible";
import { Unowned } from "alchemy/AdoptPolicy";
import { isResolved } from "alchemy/Diff";
import { createPhysicalName } from "alchemy/PhysicalName";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as Schedule from "effect/Schedule";
import type { Providers } from "../Providers.ts";

/** A key attribute's type: string, number or binary. */
export type KeyType = "S" | "N" | "B";

export interface TableProps {
  /**
   * The database's Document API endpoint, `Database.documentApiEndpoint`.
   * Changing it replaces the table.
   */
  documentApiEndpoint: string;
  /**
   * Name of the table. If omitted, a unique name is generated from the
   * stack, stage and logical id. Changing it replaces the table.
   */
  tableName?: string;
  /** The partition (hash) key attribute. Changing it replaces the table. */
  partitionKey: string;
  /** The sort (range) key attribute. Changing it replaces the table. */
  sortKey?: string;
  /** The types of the key attributes. Changing one replaces the table. */
  attributes: Record<string, KeyType>;
}

export interface Table extends Resource<
  "YandexCloud.YDB.Table",
  TableProps,
  {
    /** The table's name. */
    tableName: string;
    /** The Document API endpoint of the table's database. */
    documentApiEndpoint: string;
    /** The partition key attribute. */
    partitionKey: string;
    /** The sort key attribute, if any. */
    sortKey: string | undefined;
  },
  never,
  Providers
> {}

/**
 * A document table in a serverless YDB database, managed through its
 * DynamoDB-compatible Document API.
 *
 * Read and write it from a Cloud Function with a database capability
 * (`YDB.DatabaseViewer`, `YDB.DatabaseEditor`): YDB grants roles per
 * database, so the table's name goes in each call.
 *
 * ### Creating a Table
 * **Example:** Partition key only
 * ```typescript
 * const db = yield* YandexCloud.YDB.Database("App", {});
 * const users = yield* YandexCloud.YDB.Table("Users", {
 *   documentApiEndpoint: db.documentApiEndpoint,
 *   partitionKey: "id",
 *   attributes: { id: "S" },
 * });
 * ```
 *
 * **Example:** Partition and sort key
 * ```typescript
 * const events = yield* YandexCloud.YDB.Table("Events", {
 *   documentApiEndpoint: db.documentApiEndpoint,
 *   partitionKey: "userId",
 *   sortKey: "at",
 *   attributes: { userId: "S", at: "N" },
 * });
 * ```
 *
 * @resource
 */
export const Table = Resource<Table>("YandexCloud.YDB.Table");

/** The table did not become `ACTIVE` in time. */
export class TableNotActive extends Data.TaggedError("YandexCloud.YDB.TableNotActive")<{
  readonly tableName: string;
  readonly status: string;
}> {}

/**
 * Run a Document API operation against one database, retrying while the
 * database is not ready to serve requests yet (503).
 */
const documentApi =
  (endpoint: string) =>
  <A, E extends { readonly _tag: string }, R>(effect: Effect.Effect<A, E, R>) =>
    effect.pipe(
      Effect.retry({
        while: (error) => error._tag === "ServiceUnavailable",
        schedule: Schedule.spaced("3 seconds"),
        times: 20,
      }),
      Effect.provide(AwsCompatible.layerDocumentApi({ endpoint })),
    );

const toName = (id: string, props: { tableName?: string } = {}) =>
  props.tableName ? Effect.succeed(props.tableName) : createPhysicalName({ id, maxLength: 255 });

const describe = (endpoint: string, tableName: string) =>
  dynamodb.describeTable({ TableName: tableName }).pipe(
    Effect.map((out) => out.Table),
    Effect.catchTag("ResourceNotFoundException", () => Effect.undefined),
    documentApi(endpoint),
  );

const keySchema = (props: TableProps): dynamodb.KeySchemaElement[] => [
  { AttributeName: props.partitionKey, KeyType: "HASH" },
  ...(props.sortKey === undefined
    ? []
    : [{ AttributeName: props.sortKey, KeyType: "RANGE" as const }]),
];

/** The key attributes' definitions: only keys are declared up front. */
const attributeDefinitions = (props: TableProps): dynamodb.AttributeDefinition[] =>
  [props.partitionKey, ...(props.sortKey === undefined ? [] : [props.sortKey])].map((name) => ({
    AttributeName: name,
    AttributeType: props.attributes[name] ?? "S",
  }));

const keyTypeOf = (props: Partial<TableProps>, name: string | undefined) =>
  name === undefined ? undefined : (props.attributes?.[name] ?? "S");

export const TableProvider = () =>
  Provider.effect(
    Table,
    Effect.gen(function* () {
      return {
        stables: ["tableName", "documentApiEndpoint", "partitionKey", "sortKey"],

        diff: Effect.fn(function* ({ id, news, olds, output }) {
          if (!isResolved(news)) return undefined;
          const tableName = yield* toName(id, news);
          if (
            tableName !== (output?.tableName ?? (yield* toName(id, olds))) ||
            news.documentApiEndpoint !== olds.documentApiEndpoint ||
            news.partitionKey !== olds.partitionKey ||
            news.sortKey !== olds.sortKey ||
            keyTypeOf(news, news.partitionKey) !== keyTypeOf(olds, olds.partitionKey) ||
            keyTypeOf(news, news.sortKey) !== keyTypeOf(olds, olds.sortKey)
          ) {
            return { action: "replace" } as const;
          }
          return undefined;
        }),

        read: Effect.fn(function* ({ id, olds, output }) {
          const endpoint = output?.documentApiEndpoint ?? olds?.documentApiEndpoint;
          if (endpoint === undefined) return undefined;
          const tableName = output?.tableName ?? (yield* toName(id, olds ?? {}));
          const table = yield* describe(endpoint, tableName);
          if (table === undefined) return undefined;
          const attrs = {
            tableName,
            documentApiEndpoint: endpoint,
            partitionKey: table.KeySchema?.find((k) => k.KeyType === "HASH")?.AttributeName ?? "",
            sortKey: table.KeySchema?.find((k) => k.KeyType === "RANGE")?.AttributeName,
          };
          // Document tables carry no labels: only a table this stack recorded
          // is known to be ours.
          return output !== undefined ? attrs : Unowned(attrs);
        }),

        reconcile: Effect.fn(function* ({ id, news, output, session }) {
          const tableName = output?.tableName ?? (yield* toName(id, news));
          const endpoint = news.documentApiEndpoint;
          const run = documentApi(endpoint);

          // Observe, then ensure — the key schema never changes in place, so
          // there is nothing to sync.
          let table = yield* describe(endpoint, tableName);
          if (table === undefined) {
            yield* dynamodb
              .createTable({
                TableName: tableName,
                KeySchema: keySchema(news),
                AttributeDefinitions: attributeDefinitions(news),
                BillingMode: "PAY_PER_REQUEST",
              })
              .pipe(
                // A concurrent create of the same table.
                Effect.catchTag("ResourceInUseException", () => Effect.void),
                run,
              );
            yield* session.note(`creating table ${tableName}`);
          }
          table = yield* dynamodb.describeTable({ TableName: tableName }).pipe(
            Effect.map((out) => out.Table),
            Effect.repeat({
              schedule: Schedule.spaced("1 second"),
              until: (t) => t?.TableStatus === "ACTIVE",
              times: 30,
            }),
            run,
          );
          if (table?.TableStatus !== "ACTIVE") {
            return yield* new TableNotActive({ tableName, status: table?.TableStatus ?? "" });
          }

          return {
            tableName,
            documentApiEndpoint: endpoint,
            partitionKey: news.partitionKey,
            sortKey: news.sortKey,
          };
        }),

        delete: Effect.fn(function* ({ output }) {
          const run = documentApi(output.documentApiEndpoint);
          yield* dynamodb.deleteTable({ TableName: output.tableName }).pipe(
            Effect.catchTag("ResourceNotFoundException", () => Effect.void),
            run,
          );
          // Wait until it is gone, so a replacement of the same name can be created.
          yield* describe(output.documentApiEndpoint, output.tableName).pipe(
            Effect.repeat({
              schedule: Schedule.spaced("1 second"),
              until: (t) => t === undefined,
              times: 30,
            }),
          );
        }),
      };
    }),
  );

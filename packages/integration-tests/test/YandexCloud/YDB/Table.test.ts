import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as YandexCloud from "@alchemy.run/yandex-cloud";
import { Database, Table } from "@alchemy.run/yandex-cloud/YDB";
import * as DynamoDB from "@distilled.cloud/aws/dynamodb";
import * as AwsCompatible from "@distilled.cloud/yandex-cloud/AwsCompatible";
import * as Effect from "effect/Effect";

const { test } = Test.make({ providers: YandexCloud.providers() });

const tags = ["provider:yandex-cloud", "provider:yandex-cloud:ydb", "live"];

const describeTable = (endpoint: string, TableName: string) =>
  DynamoDB.describeTable({ TableName }).pipe(
    Effect.map((out) => out.Table as DynamoDB.TableDescription | undefined),
    Effect.catchTag("ResourceNotFoundException", () => Effect.succeed(undefined)),
    Effect.provide(AwsCompatible.layerDocumentApi({ endpoint })),
  );

test.provider(
  "create, replace, and delete a document table",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const deployTable = (sortKey?: string) =>
        stack.deploy(
          Effect.gen(function* () {
            const db = yield* Database("TableDb", {});
            const table = yield* Table("Users", {
              documentApiEndpoint: db.documentApiEndpoint,
              partitionKey: "id",
              sortKey,
              attributes: sortKey === undefined ? { id: "S" } : { id: "S", [sortKey]: "N" },
            });
            return { endpoint: db.documentApiEndpoint, tableName: table.tableName };
          }),
        );

      const first = yield* deployTable();
      const created = yield* describeTable(first.endpoint, first.tableName);
      expect(created?.TableStatus).toBe("ACTIVE");
      expect(created?.KeySchema).toEqual([{ AttributeName: "id", KeyType: "HASH" }]);

      // The table answers data calls through the Document API.
      yield* DynamoDB.putItem({
        TableName: first.tableName,
        Item: { id: { S: "u1" }, name: { S: "Ann" } },
      }).pipe(Effect.provide(AwsCompatible.layerDocumentApi({ endpoint: first.endpoint })));
      const item = yield* DynamoDB.getItem({
        TableName: first.tableName,
        Key: { id: { S: "u1" } },
      }).pipe(Effect.provide(AwsCompatible.layerDocumentApi({ endpoint: first.endpoint })));
      expect(item.Item?.name).toEqual({ S: "Ann" });

      // A new key schema replaces the table.
      const second = yield* deployTable("at");
      const replaced = yield* describeTable(second.endpoint, second.tableName);
      expect(replaced?.KeySchema).toEqual([
        { AttributeName: "id", KeyType: "HASH" },
        { AttributeName: "at", KeyType: "RANGE" },
      ]);

      yield* stack.destroy();
    }),
  { tags, timeout: 300_000 },
);

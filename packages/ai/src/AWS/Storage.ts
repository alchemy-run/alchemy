/**
 * `AI.HarnessStorage` on AWS.
 *
 * @module
 */
import * as DynamoDB from "@alchemy.run/aws/DynamoDB";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { HarnessError } from "../Harness.ts";
import { HarnessStorage } from "../HarnessStorage.ts";

const failed = (operation: string) => (cause: { readonly message?: unknown }) =>
  new HarnessError({ message: `HarnessStorage ${operation}: ${String(cause.message)}`, cause });

/**
 * Keep what a harness on AWS remembers in a DynamoDB table, so a session
 * is found again in one read and a `requestId` is exactly-once across
 * restarts and across hosts. The table's partition key must be a string
 * named `pk`, with no sort key. The host is granted `GetItem`, `PutItem`
 * and `DeleteItem` on it.
 *
 * **Example:** A table for the harness
 * ```typescript
 * import * as AIAWS from "@alchemy.run/ai/AWS";
 * import * as AWS from "@alchemy.run/aws";
 *
 * export const Sessions = AWS.DynamoDB.Table("Sessions", {
 *   partitionKey: "pk",
 *   attributes: { pk: "S" },
 * });
 *
 * export const Storage = AIAWS.TableStorage(Sessions);
 * ```
 *
 * @layer
 * @provides AI.HarnessStorage
 * @peer @alchemy.run/aws
 */
export const TableStorage = <E, R>(
  table: Effect.Effect<DynamoDB.Table, E, R>,
): Layer.Layer<HarnessStorage, E, R> =>
  Layer.effect(
    HarnessStorage,
    Effect.gen(function* () {
      const resolved = yield* table;
      const getItem = yield* DynamoDB.GetItem(resolved);
      const putItem = yield* DynamoDB.PutItem(resolved);
      const deleteItem = yield* DynamoDB.DeleteItem(resolved);
      return {
        get: (key) =>
          getItem({ Key: { pk: { S: key } }, ConsistentRead: true }).pipe(
            Effect.map((found) => found.Item?.value?.S),
            Effect.mapError(failed("get")),
          ),
        create: (key, value) =>
          putItem({
            Item: { pk: { S: key }, value: { S: value } },
            ConditionExpression: "attribute_not_exists(pk)",
          }).pipe(
            Effect.as(true),
            Effect.catchTag("ConditionalCheckFailedException", () => Effect.succeed(false)),
            Effect.mapError(failed("create")),
          ),
        put: (key, value) =>
          putItem({ Item: { pk: { S: key }, value: { S: value } } }).pipe(
            Effect.asVoid,
            Effect.mapError(failed("put")),
          ),
        delete: (key) =>
          deleteItem({ Key: { pk: { S: key } } }).pipe(
            Effect.asVoid,
            Effect.mapError(failed("delete")),
          ),
      };
    }),
  ).pipe(
    Layer.provide(
      Layer.mergeAll(DynamoDB.GetItemHttp, DynamoDB.PutItemHttp, DynamoDB.DeleteItemHttp),
    ),
  );

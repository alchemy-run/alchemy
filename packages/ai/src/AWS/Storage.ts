/**
 * Where the harnesses of `@alchemy.run/ai/AWS` keep what they must remember.
 *
 * @module
 */
import * as DynamoDB from "@alchemy.run/aws/DynamoDB";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { HarnessError } from "../Harness.ts";

/**
 * What a harness on AWS remembers beside the service it runs on.
 * `AIAWS.ManagedAgentsHarness` keeps which session of the service each of yours
 * is, and which messages were sent: the service keeps everything else.
 * `AIAWS.AgentCoreHarness` keeps each session's transcript.
 *
 * Without one, a harness remembers for the life of the host only, and a
 * message's `requestId` stops being exactly-once when the host restarts.
 * Provide {@link TableStorage} wherever a host can restart.
 */
export class HarnessStorage extends Context.Service<
  HarnessStorage,
  {
    readonly get: (key: string) => Effect.Effect<string | undefined, HarnessError, RuntimeContext>;
    /** Store `value` under `key` unless it has one. Says whether it was stored. */
    readonly create: (
      key: string,
      value: string,
    ) => Effect.Effect<boolean, HarnessError, RuntimeContext>;
    readonly put: (key: string, value: string) => Effect.Effect<void, HarnessError, RuntimeContext>;
    /** Remove a value. Does nothing when there is none. */
    readonly delete: (key: string) => Effect.Effect<void, HarnessError, RuntimeContext>;
  }
>()("AI.AWS.HarnessStorage") {}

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
 * @provides AI.AWS.HarnessStorage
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

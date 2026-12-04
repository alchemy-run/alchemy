/**
 * Where `AIAWS.ClaudeHarness` keeps the little it must remember.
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
 * What `AIAWS.ClaudeHarness` remembers beside the service: which session of
 * the service each of yours is, which messages were sent, and who a session
 * acts as. The service keeps everything else.
 *
 * Without one, the harness remembers for the life of the host only. It then
 * finds a session again by scanning the project's sessions for its title,
 * and a message's `requestId` stops being exactly-once when the host
 * restarts. Provide {@link ClaudeTableStorage} wherever a host can restart.
 */
export class ClaudeStorage extends Context.Service<
  ClaudeStorage,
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
>()("AI.AWS.ClaudeStorage") {}

const failed = (operation: string) => (cause: { readonly message?: unknown }) =>
  new HarnessError({ message: `ClaudeStorage ${operation}: ${String(cause.message)}`, cause });

/**
 * Keep what `AIAWS.ClaudeHarness` remembers in a DynamoDB table, so a
 * session is found again in one read and a `requestId` is exactly-once
 * across restarts and across hosts. The table's partition key must be a
 * string named `pk`, with no sort key. The host is granted `GetItem`,
 * `PutItem` and `DeleteItem` on it.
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
 * export const Storage = AIAWS.ClaudeTableStorage(Sessions);
 * ```
 *
 * @layer
 * @provides AI.AWS.ClaudeStorage
 * @peer @alchemy.run/aws
 */
export const ClaudeTableStorage = <E, R>(
  table: Effect.Effect<DynamoDB.Table, E, R>,
): Layer.Layer<ClaudeStorage, E, R> =>
  Layer.effect(
    ClaudeStorage,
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

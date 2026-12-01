import * as Binding from "alchemy/Binding";
import type * as Effect from "effect/Effect";
import type { DatabaseClient, RoleOperations } from "./BindingHttp.ts";
import type { Database } from "./Database.ts";

/** The client {@link DatabaseViewer} returns: the Document API operations `ydb.viewer` allows. */
export type DatabaseViewerClient = DatabaseClient<RoleOperations["viewer"][number]>;

/**
 * The `ydb.viewer` role on one serverless YDB database. Everything `DatabaseAuditor` does, plus read data: get, query and scan items.
 *
 * Binding it to a Cloud Function assigns `ydb.viewer` on this database only to
 * the function's service account; YDB has no per-table roles, so each call
 * names its `TableName`. Calls go to the database's Document API
 * (DynamoDB-compatible) with the function's IAM token. Provide the
 * implementation with `Effect.provide(YandexCloud.YDB.DatabaseViewerHttp)`.
 *
 * @see https://yandex.cloud/docs/ydb/security/
 *
 * ### Read an item
 * **Example:** Read an item from a function
 * ```typescript
 * // init
 * const db = yield* YandexCloud.YDB.DatabaseViewer(Users);
 *
 * // runtime
 * const { Item } = yield* db.getItem({
 *   TableName: "users",
 *   Key: { id: { S: "u1" } },
 * });
 * ```
 *
 * @binding
 */
export interface DatabaseViewer extends Binding.Service<
  DatabaseViewer,
  "YandexCloud.YDB.DatabaseViewer",
  (database: Database) => Effect.Effect<DatabaseViewerClient>
> {}

export const DatabaseViewer = Binding.Service<DatabaseViewer>("YandexCloud.YDB.DatabaseViewer");

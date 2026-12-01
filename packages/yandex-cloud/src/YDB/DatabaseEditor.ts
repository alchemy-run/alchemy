import * as Binding from "alchemy/Binding";
import type * as Effect from "effect/Effect";
import type { DatabaseClient, RoleOperations } from "./BindingHttp.ts";
import type { Database } from "./Database.ts";

/** The client {@link DatabaseEditor} returns: the Document API operations `ydb.editor` allows. */
export type DatabaseEditorClient = DatabaseClient<RoleOperations["editor"][number]>;

/**
 * The `ydb.editor` role on one serverless YDB database. Everything `DatabaseViewer` does, plus write and delete items and create, change and drop tables.
 *
 * Binding it to a Cloud Function assigns `ydb.editor` on this database only to
 * the function's service account; YDB has no per-table roles, so each call
 * names its `TableName`. Calls go to the database's Document API
 * (DynamoDB-compatible) with the function's IAM token. Provide the
 * implementation with `Effect.provide(YandexCloud.YDB.DatabaseEditorHttp)`.
 *
 * @see https://yandex.cloud/docs/ydb/security/
 *
 * ### Write an item
 * **Example:** Write an item from a function
 * ```typescript
 * // init
 * const db = yield* YandexCloud.YDB.DatabaseEditor(Users);
 *
 * // runtime
 * yield* db.putItem({
 *   TableName: "users",
 *   Item: { id: { S: "u1" }, name: { S: "Ann" } },
 * });
 * ```
 *
 * @binding
 */
export interface DatabaseEditor extends Binding.Service<
  DatabaseEditor,
  "YandexCloud.YDB.DatabaseEditor",
  (database: Database) => Effect.Effect<DatabaseEditorClient>
> {}

export const DatabaseEditor = Binding.Service<DatabaseEditor>("YandexCloud.YDB.DatabaseEditor");

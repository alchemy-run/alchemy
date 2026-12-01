import * as Binding from "alchemy/Binding";
import type * as Effect from "effect/Effect";
import type { DatabaseClient, RoleOperations } from "./BindingHttp.ts";
import type { Database } from "./Database.ts";

/** The client {@link DatabaseAdmin} returns: the Document API operations `ydb.admin` allows. */
export type DatabaseAdminClient = DatabaseClient<RoleOperations["admin"][number]>;

/**
 * The `ydb.admin` role on one serverless YDB database. Everything `DatabaseEditor` does. The role also manages the database's access bindings, which the control plane does, so the client is the editor's.
 *
 * Binding it to a Cloud Function assigns `ydb.admin` on this database only to
 * the function's service account; YDB has no per-table roles, so each call
 * names its `TableName`. Calls go to the database's Document API
 * (DynamoDB-compatible) with the function's IAM token. Provide the
 * implementation with `Effect.provide(YandexCloud.YDB.DatabaseAdminHttp)`.
 *
 * @see https://yandex.cloud/docs/ydb/security/
 *
 * ### Write an item
 * **Example:** Write an item from a function
 * ```typescript
 * // init
 * const db = yield* YandexCloud.YDB.DatabaseAdmin(Users);
 *
 * // runtime
 * yield* db.putItem({
 *   TableName: "users",
 *   Item: { id: { S: "u1" } },
 * });
 * ```
 *
 * @binding
 */
export interface DatabaseAdmin extends Binding.Service<
  DatabaseAdmin,
  "YandexCloud.YDB.DatabaseAdmin",
  (database: Database) => Effect.Effect<DatabaseAdminClient>
> {}

export const DatabaseAdmin = Binding.Service<DatabaseAdmin>("YandexCloud.YDB.DatabaseAdmin");

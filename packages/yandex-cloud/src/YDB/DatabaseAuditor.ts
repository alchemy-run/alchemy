import * as Binding from "alchemy/Binding";
import type * as Effect from "effect/Effect";
import type { DatabaseClient, RoleOperations } from "./BindingHttp.ts";
import type { Database } from "./Database.ts";

/** The client {@link DatabaseAuditor} returns: the Document API operations `ydb.auditor` allows. */
export type DatabaseAuditorClient = DatabaseClient<RoleOperations["auditor"][number]>;

/**
 * The `ydb.auditor` role on one serverless YDB database. Table metadata only (list and describe tables), never data.
 *
 * Binding it to a Cloud Function assigns `ydb.auditor` on this database only to
 * the function's service account; YDB has no per-table roles, so each call
 * names its `TableName`. Calls go to the database's Document API
 * (DynamoDB-compatible) with the function's IAM token. Provide the
 * implementation with `Effect.provide(YandexCloud.YDB.DatabaseAuditorHttp)`.
 *
 * @see https://yandex.cloud/docs/ydb/security/
 *
 * ### List the tables
 * **Example:** List the tables from a function
 * ```typescript
 * // init
 * const db = yield* YandexCloud.YDB.DatabaseAuditor(Users);
 *
 * // runtime
 * const tables = yield* db.listTables({});
 * ```
 *
 * @binding
 */
export interface DatabaseAuditor extends Binding.Service<
  DatabaseAuditor,
  "YandexCloud.YDB.DatabaseAuditor",
  (database: Database) => Effect.Effect<DatabaseAuditorClient>
> {}

export const DatabaseAuditor = Binding.Service<DatabaseAuditor>("YandexCloud.YDB.DatabaseAuditor");

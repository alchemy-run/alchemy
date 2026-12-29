import type * as spanner from "@distilled.cloud/gcp/spanner_v1";
import * as Binding from "alchemy/Binding";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import type * as Effect from "effect/Effect";
import type { OperationFailed, OperationTimedOut } from "../Operation.ts";
import type { Database } from "./Database.ts";

export type UpdateDdlError =
  | spanner.UpdateDdlProjectsInstancesDatabasesError
  | spanner.GetProjectsInstancesDatabasesOperationsError
  | OperationFailed
  | OperationTimedOut;

/**
 * Change the schema of a Cloud Spanner database from a running Function:
 * the statements are applied in order as one schema change, and the call
 * returns once Spanner has finished it.
 *
 * A database's schema is usually its `migrations`, applied at deploy. Use
 * this for a schema a program derives while it runs, such as views made
 * from a model. It grants the Function `roles/spanner.databaseAdmin` on the
 * database.
 *
 * ### Changing the Schema
 * **Example:** Make a table and a view over it
 * ```typescript
 * const updateDdl = yield* GCP.Spanner.UpdateDdl(database);
 *
 * // inside a handler
 * yield* updateDdl([
 *   "CREATE TABLE IF NOT EXISTS Accounts (AccountId STRING(64), Balance INT64) PRIMARY KEY (AccountId)",
 *   "CREATE OR REPLACE VIEW Overdrawn SQL SECURITY INVOKER AS SELECT a.AccountId FROM Accounts a WHERE a.Balance < 0",
 * ]);
 * ```
 *
 * @binding
 */
export interface UpdateDdl extends Binding.Service<
  UpdateDdl,
  "GCP.Spanner.UpdateDdl",
  (
    database: Database,
  ) => Effect.Effect<
    (statements: ReadonlyArray<string>) => Effect.Effect<void, UpdateDdlError, RuntimeContext>
  >
> {}

export const UpdateDdl = Binding.Service<UpdateDdl>("GCP.Spanner.UpdateDdl");

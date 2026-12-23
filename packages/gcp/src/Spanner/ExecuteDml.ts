import type * as spanner from "@distilled.cloud/gcp/spanner_v1";
import * as Binding from "alchemy/Binding";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import * as Data from "effect/Data";
import type * as Effect from "effect/Effect";
import type { Database } from "./Database.ts";

/** A DML statement Spanner refused: nothing of its transaction was kept. */
export class DmlFailed extends Data.TaggedError("GCP.Spanner.DmlFailed")<{
  readonly message: string;
  /** The position of the statement that failed, counted from zero. */
  readonly statement: number;
}> {}

export type ExecuteDmlError =
  | spanner.CreateProjectsInstancesDatabasesSessionsError
  | spanner.ExecuteBatchDmlProjectsInstancesDatabasesSessionsError
  | spanner.CommitProjectsInstancesDatabasesSessionsError
  | DmlFailed;

/**
 * Run `INSERT`, `UPDATE` and `DELETE` statements on a Cloud Spanner database
 * as one read-write transaction: every statement is kept, or none is.
 *
 * `ExecuteSql` runs a query in a transaction of its own, which Spanner does
 * not allow for DML. This binding begins the transaction with the first
 * statement and commits it after the last. It grants the Function
 * `roles/spanner.databaseUser` on the database.
 *
 * ### Writing Rows
 * **Example:** Move money between two accounts, or not at all
 * ```typescript
 * const write = yield* GCP.Spanner.ExecuteDml(database);
 *
 * // inside a handler
 * yield* write([
 *   "UPDATE Accounts SET Balance = Balance - 20 WHERE AccountId = 'a-1'",
 *   "UPDATE Accounts SET Balance = Balance + 20 WHERE AccountId = 'a-2'",
 * ]);
 * ```
 *
 * @binding
 */
export interface ExecuteDml extends Binding.Service<
  ExecuteDml,
  "GCP.Spanner.ExecuteDml",
  (
    database: Database,
  ) => Effect.Effect<
    (statements: ReadonlyArray<string>) => Effect.Effect<void, ExecuteDmlError, RuntimeContext>
  >
> {}

export const ExecuteDml = Binding.Service<ExecuteDml>("GCP.Spanner.ExecuteDml");

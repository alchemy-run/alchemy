import * as Binding from "alchemy/Binding";
import type { QueryDatabaseClient } from "alchemy/Workers/Workerd/D1";
import type * as Effect from "effect/Effect";
import type { Database } from "./Database.ts";

export { PreparedStatement, type QueryDatabaseClient } from "alchemy/Workers/Workerd/D1";

/**
 * Bind a {@link Database} to a Worker and obtain its Effect client:
 * `prepare`, `exec` and `batch`.
 *
 * `QueryDatabase` is at once the binding's Context tag, its type, and the
 * callable: `yield* Workerd.D1.QueryDatabase(App)`.
 *
 * @binding
 * @product D1
 * @category Storage & Databases
 */
export interface QueryDatabase extends Binding.Service<
  QueryDatabase,
  "Workerd.D1.QueryDatabase",
  (database: Database) => Effect.Effect<QueryDatabaseClient>
> {}

export const QueryDatabase = Binding.Service<QueryDatabase>("Workerd.D1.QueryDatabase");

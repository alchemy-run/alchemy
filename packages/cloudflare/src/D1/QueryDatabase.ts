import * as Binding from "alchemy/Binding";
import type { QueryDatabaseClient } from "alchemy/Workers/Workerd/D1";
import * as Effect from "effect/Effect";
import type { Database } from "./Database.ts";

/**
 * Bind a {@link Database} to a Worker and obtain the Effect-native D1
 * connection client (`prepare`, `exec`, `batch`, `raw`).
 *
 * `QueryDatabase` is a single identifier that is simultaneously the binding's
 * Context tag, its type, and the callable —
 * `yield* Cloudflare.D1.QueryDatabase(db)`.
 *
 * **Example:** Querying a database inside a Worker
 * ```typescript
 * const db = yield* Cloudflare.D1.QueryDatabase(MyDatabase);
 * const rows = yield* db.prepare("SELECT * FROM users").all();
 * ```
 *
 * @binding
 * @product D1
 * @category Storage & Databases
 */
export interface QueryDatabase extends Binding.Service<
  QueryDatabase,
  "Cloudflare.D1.QueryDatabase",
  (database: Database) => Effect.Effect<QueryDatabaseClient>
> {}

export const QueryDatabase = Binding.Service<QueryDatabase>("Cloudflare.D1.QueryDatabase");

export { PreparedStatement, type QueryDatabaseClient } from "alchemy/Workers/Workerd/D1";

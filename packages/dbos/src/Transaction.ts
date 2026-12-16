import type { DBOSDataSource } from "@dbos-inc/dbos-sdk/datasource";
import * as Effect from "effect/Effect";

/**
 * Run a worker operation on a registered DBOS datasource. Read the driver's
 * transaction client inside the Effect. The datasource commits the result
 * checkpoint with the writes and rolls back both when the Effect fails.
 *
 * **Example:** Update inventory through a NodePostgresDataSource
 * ```typescript
 * yield* DBOS.transaction(inventory, { name: "Reserve" },
 *   Effect.tryPromise(() => inventory.client.query(
 *     "UPDATE stock SET available = available - 1 WHERE sku = $1", [sku],
 *   ).then(result => result.rowCount)),
 * );
 * ```
 */
export const transaction = <Config extends { name?: string }, A, E, R>(
  source: Pick<DBOSDataSource<Config>, "runTransaction">,
  options: Config & { name: string },
  body: Effect.Effect<A, E, R>,
) =>
  Effect.gen(function* () {
    const run = Effect.runPromiseWith(yield* Effect.context<R>());
    return yield* Effect.tryPromise(() => source.runTransaction(() => run(body), options));
  });

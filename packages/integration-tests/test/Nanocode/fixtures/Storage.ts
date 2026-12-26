import { Storage, type Contracts } from "@alchemy.run/nanocode";
import { SqliteStorage } from "@alchemy.run/nanocode/Bun";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

/** Storage in memory whose transactions go through `on`. */
export const intercepted = (
  on: (
    statements: Contracts.Statement[],
    run: () => ReturnType<Contracts.SqlHost["transaction"]>,
  ) => ReturnType<Contracts.SqlHost["transaction"]>,
) =>
  Layer.effect(
    Storage,
    Effect.gen(function* () {
      const storage = yield* Storage;
      const host = Effect.isEffect(storage.sql) ? yield* storage.sql : storage.sql;
      return {
        ...storage,
        sql: {
          ...host,
          transaction: (kind, op, statements, ...rest) =>
            on(statements, () => host.transaction(kind, op, statements, ...rest)),
        },
      };
    }),
  ).pipe(Layer.provide(SqliteStorage(":memory:")));

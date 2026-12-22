import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { Sql } from "nanocode-ts/postgres";
import { postgresStorage } from "./internal/postgresGates.ts";
import { compileWasm } from "./internal/wasm.ts";
import { Storage, failure } from "./Runtime.ts";

const connect = (url: string, options?: Sql.Options) =>
  Effect.acquireRelease(Effect.try({ try: () => Sql.open(url, options), catch: failure }), (sql) =>
    Effect.promise(() => sql.close()),
  );

/**
 * Store native session gates on PostgreSQL from Node.js. Use with Nanocode.open.
 * Each HarnessLive instance takes exclusive ownership of the chosen schema.
 *
 * @layer
 * @provides Nanocode.Storage
 * @peer postgres
 */
export const PostgresStorage = (url: string, options?: Sql.Options) =>
  Layer.effect(
    Storage,
    Effect.gen(function* () {
      if (process.versions.bun)
        return yield* failure(new Error("PostgreSQL session storage requires Node.js"));
      const sql = yield* connect(url, options);
      const storage = yield* Effect.tryPromise({ try: () => postgresStorage(sql), catch: failure });
      const module = yield* Effect.tryPromise({ try: compileWasm, catch: failure });
      return { module: () => module, ...storage };
    }),
  );

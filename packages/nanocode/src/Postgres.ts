import { readFile } from "node:fs/promises";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { Sql } from "nanocode-ts/postgres";
import { postgresStorage } from "./internal/postgresGates.ts";
import { Storage, failure } from "./Runtime.ts";

const connect = (url: string, options?: Sql.Options) =>
  Effect.acquireRelease(Effect.try({ try: () => Sql.open(url, options), catch: failure }), (sql) =>
    Effect.promise(() => sql.close()),
  );

const compile = (asset: string) =>
  Effect.tryPromise({
    try: async () =>
      WebAssembly.compile(await readFile(new URL(import.meta.resolve("nanocode-ts/" + asset)))),
    catch: failure,
  });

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
      const module = yield* compile("nanocode_wasm.wasm");
      return { module: () => module, ...storage };
    }),
  );

import { InstanceDatabase } from "@alchemy.run/effect-cluster/Host";
import { Callbacks } from "alchemy/Callback";
import { sha256 } from "alchemy/Util/sha256";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import type { Contracts } from "nanocode-ts";
import { postgresStorage } from "../internal/postgresGates.ts";
import { Storage } from "../Runtime.ts";

type Database = Extract<InstanceDatabase["Service"], { kind: "postgres" }>;

let compiled: Promise<WebAssembly.Module> | undefined;
async function loadModule() {
  const { readFile } = await import("node:fs/promises");
  return WebAssembly.compile(
    await readFile(new URL(import.meta.resolve("nanocode-ts/nanocode_wasm.wasm"))),
  );
}

async function postgres({ sql, object }: Database) {
  const { Sql } = await import("nanocode-ts/postgres");
  const schema = "alchemy_nc_" + (await Effect.runPromise(sha256(object))).slice(0, 48);
  const host: Contracts.SqlHost = {
    dialect: "postgres",
    transaction: (_kind, _operation, statements, access) =>
      Effect.runPromise(
        sql.withTransaction(
          Effect.gen(function* () {
            if (access === "schema") {
              yield* sql.unsafe("SELECT pg_advisory_xact_lock(hashtext($1))", [schema]);
              yield* sql.unsafe("CREATE SCHEMA IF NOT EXISTS " + schema);
            }
            yield* sql.unsafe("SET LOCAL search_path TO " + schema);
            const result: Contracts.SqlValue[][][] = [];
            for (const [query, ...params] of statements) {
              const rows = yield* sql.unsafe(
                Sql.translate(query),
                params.map((p) => (p instanceof ArrayBuffer ? Buffer.from(p) : p)),
              ).values;
              result.push(
                rows.map((row) =>
                  row.map((value) =>
                    value instanceof Uint8Array
                      ? Uint8Array.from(value).buffer
                      : (value as Contracts.SqlValue),
                  ),
                ),
              );
            }
            return result;
          }),
        ),
      ),
  };
  return { ...(await postgresStorage(host)), module: () => () => (compiled ??= loadModule()) };
}

/**
 * Store a harness in the Effect Cluster entity's Durable Object or a private
 * schema on the runner's PostgreSQL connection. Use with AICluster.EntitySessions.
 *
 * @layer
 * @provides Nanocode.Storage
 * @peer @alchemy.run/effect-cluster
 * @peer postgres
 */
export const EntityStorage: Layer.Layer<Storage> = Layer.effect(
  Storage,
  Effect.gen(function* () {
    const database = yield* Effect.serviceOption(InstanceDatabase);
    const callbacks = yield* Effect.serviceOption(Callbacks);
    if (database._tag === "None") {
      const error = new Error("Nanocode.EntityStorage requires an Effect Cluster entity");
      return {
        module: () => {
          throw error;
        },
        sql: Effect.die(error),
      };
    }
    const db = database.value;
    const storage =
      db.kind === "postgres"
        ? yield* Effect.promise(() => postgres(db))
        : {
            module: () => async () => (await import("nanocode-ts/nanocode_wasm.wasm")).default,
            sql: Effect.promise(async () => {
              const { Sql } = await import("nanocode-ts/cloudflare");
              return Sql.create(db.storage as Parameters<typeof Sql.create>[0]);
            }),
          };
    return {
      ...storage,
      callbacks: callbacks._tag === "Some" ? Layer.succeed(Callbacks, callbacks.value) : undefined,
    };
  }),
);

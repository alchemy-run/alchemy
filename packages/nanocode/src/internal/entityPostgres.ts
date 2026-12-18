import type { InstanceDatabase } from "@alchemy.run/effect-cluster/Host";
import { sha256 } from "alchemy/Util/sha256";
import * as Effect from "effect/Effect";
import type { Contracts } from "nanocode-ts";
import type { Storage } from "../Runtime.ts";
import { postgresStorage } from "./postgresGates.ts";

let compiled: Promise<WebAssembly.Module> | undefined;
async function loadModule() {
  const { readFile } = await import("node:fs/promises");
  return WebAssembly.compile(
    await readFile(new URL(import.meta.resolve("nanocode-ts/nanocode_wasm.wasm"))),
  );
}

export async function entityStorage(db: InstanceDatabase["Service"]): Promise<Storage["Service"]> {
  if (db.kind !== "postgres") throw new Error("The Node runner requires PostgreSQL");
  const { sql, object } = db;
  const { Sql } = await import("nanocode-ts/postgres");
  const entity = await Effect.runPromise(sha256(object));
  const host: Contracts.SqlHost = {
    dialect: "postgres",
    transaction: (_kind, _operation, statements, access) =>
      Effect.runPromise(
        sql.withTransaction(
          Effect.gen(function* () {
            if (access === "schema") {
              yield* sql.unsafe(
                "SELECT pg_advisory_xact_lock(hashtext('nanocode-ts/postgres schema'))",
              );
            }
            if (access !== "read")
              yield* sql.unsafe("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [object]);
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
  return {
    ...(await postgresStorage(host, entity)),
    module: () => () => (compiled ??= loadModule()),
  };
}

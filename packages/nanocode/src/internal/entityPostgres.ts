import type { InstanceDatabase } from "@alchemy.run/effect-cluster/Host";
import { sha256 } from "alchemy/Util/sha256";
import * as Effect from "effect/Effect";
import type { Contracts } from "nanocode-ts";
import type { Storage } from "../Runtime.ts";
import { postgresStorage } from "./postgres.ts";
import { compileWasm } from "./wasm.ts";

let compiled: Promise<WebAssembly.Module> | undefined;

/** A column as `nanocode-ts/postgres` reads it: Nanocode's own log takes integers as their bytes. */
function cell(text: string | null, type: number, native: boolean): Contracts.SqlValue {
  if (text === null) return null;
  if (type === 17) return Uint8Array.from(Buffer.from(text.slice(2), "hex")).buffer;
  if (native && type === 20) {
    const bytes = new ArrayBuffer(8);
    new DataView(bytes).setBigInt64(0, BigInt(text));
    return bytes;
  }
  if (type === 16)
    return native ? Uint8Array.of(text === "t" ? 1 : 0).buffer : Number(text === "t");
  return text;
}

export async function entityStorage(db: InstanceDatabase["Service"]): Promise<Storage["Service"]> {
  if (db.kind !== "postgres") throw new Error("The Node runner requires PostgreSQL");
  const { sql, object } = db;
  const { Sql } = await import("nanocode-ts/postgres");
  const entity = await Effect.runPromise(sha256(object));
  const host: Contracts.SqlHost = {
    dialect: "postgres",
    transaction: (_kind, operation, statements, access) =>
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
              const { fields, values } = yield* sql.queryTextValues(
                Sql.translate(query),
                params.map((p) => (p instanceof ArrayBuffer ? Buffer.from(p) : p)),
              );
              const native = operation.startsWith("mws_");
              result.push(
                values.map((row) =>
                  row.map((text, i) => cell(text, fields[i]!.dataTypeId, native)),
                ),
              );
            }
            return result;
          }),
        ),
      ),
  };
  return {
    ...postgresStorage(host, entity),
    module: () => () => (compiled ??= compileWasm()),
  };
}

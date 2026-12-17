import type { EngineValues } from "@alchemy.run/ai/Harness";
import * as Effect from "effect/Effect";
import type { Contracts } from "nanocode-ts";
import { failure } from "../Runtime.ts";

export function store(sql: Contracts.SqlHost) {
  const run = async (...statements: Contracts.Statement[]) => {
    if (!sql.sole_writer || sql.dialect === "postgres")
      throw new Error("Nanocode.HarnessLive needs single-writer SQLite");
    return sql.transaction("store", "alchemy", [
      ["CREATE TABLE IF NOT EXISTS alchemy_nanocode (key TEXT PRIMARY KEY, value TEXT NOT NULL)"],
      ...statements,
    ]);
  };
  const write = (statement: Contracts.Statement) =>
    Effect.asVoid(Effect.tryPromise({ try: () => run(statement), catch: failure }));
  const values: EngineValues = {
    get: (key) =>
      Effect.tryPromise({
        try: async () => {
          const [, rows] = await run(["SELECT value FROM alchemy_nanocode WHERE key = ?", key]);
          const value = rows?.[0]?.[0];
          return typeof value === "string" ? value : undefined;
        },
        catch: failure,
      }),
    put: (key, value) =>
      write(["INSERT OR REPLACE INTO alchemy_nanocode VALUES (?,?)", key, value]),
    delete: (key) => write(["DELETE FROM alchemy_nanocode WHERE key = ?", key]),
  };
  // Nanocode 1.0 has no delete-session operation.
  const tables = (id: string) => {
    const hex = id.replaceAll("-", "");
    if (!/^[a-f0-9]{32}$/.test(hex)) throw new Error("Invalid Nanocode session id");
    const prefix = "nc_" + hex + "_";
    const host: Contracts.SqlHost = {
      ...sql,
      transaction: (kind, op, statements, access, reach) =>
        sql.transaction(
          kind,
          op,
          statements.map(([query, ...params]) => [
            query.replace(/\b(nanocode_formats|mws_\w+)\b/g, prefix + "$1"),
            ...params,
          ]),
          access,
          reach,
        ),
    };
    return {
      host,
      inbox: inbox(prefix + "inbox"),
      remove: async (key: string) => {
        const [, names] = await run([
          "SELECT name FROM sqlite_master WHERE type='table' AND name GLOB ?",
          prefix + "*",
        ]);
        const drops = names!.map(([name]): Contracts.Statement => {
          if (typeof name !== "string" || !/^\w+$/.test(name) || !name.startsWith(prefix))
            throw new Error("Invalid GateLog table");
          return ["DROP TABLE IF EXISTS " + name];
        });
        await run(...drops, ["DELETE FROM alchemy_nanocode WHERE key = ?", key]);
      },
    };
  };
  function inbox(table: string) {
    const execute = async (statement: Contracts.Statement) => {
      const [, rows] = await sql.transaction("store", "inbox", [
        ["CREATE TABLE IF NOT EXISTS " + table + " (id TEXT UNIQUE, prompt TEXT, model TEXT)"],
        statement,
      ]);
      return rows!;
    };
    return {
      add: (request: string, text: string, model?: string) =>
        execute([
          "INSERT OR IGNORE INTO " + table + " VALUES (?,?,?)",
          request,
          text,
          model ?? null,
        ]),
      clear: (request: string) => execute(["DELETE FROM " + table + " WHERE id=?", request]),
      list: async () =>
        (await execute(["SELECT id,prompt,model FROM " + table + " ORDER BY rowid"])).map(
          ([id, text, model]) => ({
            id: id as string,
            text: text as string,
            model: typeof model === "string" ? model : undefined,
          }),
        ),
    };
  }
  return { values, tables };
}

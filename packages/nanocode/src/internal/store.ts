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
  const values: EngineValues = {
    get: (key) =>
      Effect.tryPromise({
        try: async () =>
          (await run(["SELECT value FROM alchemy_nanocode WHERE key = ?", key]))[1]?.[0]?.[0] as
            | string
            | undefined,
        catch: failure,
      }),
    put: (key, value) =>
      Effect.tryPromise({
        try: async () => {
          await run(["INSERT OR REPLACE INTO alchemy_nanocode VALUES (?,?)", key, value]);
        },
        catch: failure,
      }),
    delete: (key) =>
      Effect.tryPromise({
        try: async () => {
          await run(["DELETE FROM alchemy_nanocode WHERE key = ?", key]);
        },
        catch: failure,
      }),
  };
  // Nanocode 1.0 has no delete-session operation.
  const tables = (id: string) => {
    if (!/^[a-f0-9-]{36}$/.test(id)) throw new Error("Invalid Nanocode session id");
    const prefix = "nc_" + id.replaceAll("-", "") + "_";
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
  function inbox(id: string) {
    const table = "nc_" + id.replaceAll("-", "") + "_inbox";
    if (!/^nc_[a-f0-9]{32}_inbox$/.test(table)) throw new Error("Invalid session id");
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
  return { values, tables, inbox };
}

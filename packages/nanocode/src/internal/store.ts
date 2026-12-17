import type { EngineValues } from "@alchemy.run/ai/Harness";
import * as Effect from "effect/Effect";
import type { Contracts } from "nanocode-ts";
import { failure } from "../Runtime.ts";

// GateLog 1.0 uses these identifiers in both SQL and sqlite_master lookups.
// Reject new DDL before it can create shared state in a multi-session database.
const gateTables = new Set([
  "nanocode_formats",
  "mws_root",
  "mws_gate",
  "mws_spill",
  "mws_template",
]);
function scopedStatement(
  prefix: string,
  [query, ...params]: Contracts.Statement,
): Contracts.Statement {
  if (/^\s*(CREATE|DROP|ALTER)\b/i.test(query)) {
    const table = /^\s*(?:CREATE|ALTER|DROP) TABLE (?:IF (?:NOT )?EXISTS )?(\w+)\b/i.exec(
      query,
    )?.[1];
    if (!table || !gateTables.has(table)) throw new Error("Unsupported Nanocode schema change");
  }
  return [
    query.replace(/\b\w+\b/g, (word) => (gateTables.has(word) ? prefix + word : word)),
    ...params,
  ];
}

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
          statements.map((statement) => scopedStatement(prefix, statement)),
          access,
          reach,
        ),
    };
    return {
      host,
      inbox: inbox(prefix + "inbox"),
      calls: calls(prefix + "calls"),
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
  function calls(table: string) {
    const execute = async (statement: Contracts.Statement) => {
      const [, rows] = await sql.transaction("store", "calls", [
        [
          "CREATE TABLE IF NOT EXISTS " +
            table +
            " (id TEXT PRIMARY KEY, turn TEXT, name TEXT, context TEXT, receipt TEXT)",
        ],
        statement,
      ]);
      return rows!;
    };
    return {
      begin: async (turn: string, name: string, context: Contracts.ToolCallContext) => {
        const inserted = await execute([
          "INSERT INTO " + table + " VALUES (?,?,?,?,NULL) ON CONFLICT(id) DO NOTHING RETURNING id",
          context.call_id,
          turn,
          name,
          JSON.stringify(context),
        ]);
        if (inserted.length) return true;
        const matching = await execute([
          "SELECT id FROM " + table + " WHERE id=? AND turn=? AND name=?",
          context.call_id,
          turn,
          name,
        ]);
        if (!matching.length) throw new Error("Nanocode reused a tool call ID");
        return false;
      },
      receipt: (id: string, result: string) =>
        execute(["UPDATE " + table + " SET receipt=? WHERE id=?", result, id]),
      finish: (turn: string) =>
        execute(["DELETE FROM " + table + " WHERE turn=? AND receipt IS NULL", turn]),
      list: async () =>
        (await execute(["SELECT name, context, receipt FROM " + table])).map(
          ([name, context, receipt]) => ({
            name: name as string,
            context: JSON.parse(context as string) as Contracts.ToolCallContext,
            receipt: typeof receipt === "string" ? receipt : undefined,
          }),
        ),
    };
  }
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

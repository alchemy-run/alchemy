import type { EngineValues } from "@alchemy.run/ai/Harness";
import type { SessionEntry, SessionItem } from "@alchemy.run/ai/Session";
import { threadStateKey } from "@alchemy.run/ai/ThreadState";
import * as Effect from "effect/Effect";
import type { Contracts } from "nanocode-ts";
import { storageError as failure } from "../Errors.ts";
import { forgetLog } from "./postgres.ts";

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

/** How a turn ended. Nanocode's log can compact away its own record of an older turn. */
export type Outcome = Pick<Contracts.TurnReport, "request_id" | "status"> & {
  error?: unknown;
};

/** The images and PDFs of a message, as Nanocode takes them with its prompt. */
export interface Media {
  readonly images: string[];
  readonly files: Contracts.PromptFile[];
}

export function store(sql: Contracts.SqlHost, entity = "") {
  const postgres = sql.dialect === "postgres";
  const run = async (...statements: Contracts.Statement[]) => {
    if (postgres)
      return sql.transaction(
        "store",
        "alchemy",
        statements,
        statements.length === 1 && statements[0]![0].startsWith("SELECT ") ? "read" : undefined,
      );
    return sql.transaction("store", "alchemy", [
      ["CREATE TABLE IF NOT EXISTS alchemy_nanocode (key TEXT PRIMARY KEY, value TEXT NOT NULL)"],
      ...statements,
    ]);
  };
  const write = (...statements: Contracts.Statement[]) =>
    Effect.asVoid(Effect.tryPromise({ try: () => run(...statements), catch: failure }));
  const put = (key: string, value: string): Contracts.Statement => [
    "INSERT INTO alchemy_nanocode VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
    entity + key,
    value,
  ];
  /** Remove a session's row, every value kept under its name, and its state, kept under its id. */
  const forget = (name: string, id = ""): Contracts.Statement => [
    "DELETE FROM alchemy_nanocode WHERE key IN (?,?,?,?)",
    ...["session:" + name, "as:" + name, "config:" + name, threadStateKey(id)].map(
      (key) => entity + key,
    ),
  ];
  const values: EngineValues = {
    get: (key) =>
      Effect.tryPromise({
        try: async () => {
          const rows = (
            await run(["SELECT value FROM alchemy_nanocode WHERE key = ?", entity + key])
          ).at(-1);
          const value = rows?.[0]?.[0];
          return typeof value === "string" ? value : undefined;
        },
        catch: failure,
      }),
    put: (key, value) => write(put(key, value)),
    delete: (key) => write(["DELETE FROM alchemy_nanocode WHERE key = ?", entity + key]),
  };
  // Nanocode 1.0 has no delete-session operation.
  const tables = (id: string) => {
    const hex = id.replaceAll("-", "");
    if (!/^[a-f0-9]{32}$/.test(hex)) throw new Error("Invalid Nanocode session id");
    const prefix = "nc_" + hex + "_";
    const session = entity + id;
    function rows(suffix: string, schema: string) {
      const table = postgres ? "alchemy_nc_" + suffix : prefix + suffix;
      const init: Contracts.Statement[] = postgres
        ? []
        : [["CREATE TABLE IF NOT EXISTS " + table + " (" + schema + ")"]];
      const where = (
        query: string,
        condition = "",
        ...args: Contracts.SqlValue[]
      ): Contracts.Statement => {
        const clauses = [...(postgres ? ["session=?"] : []), ...(condition ? [condition] : [])];
        return [
          query + table + (clauses.length ? " WHERE " + clauses.join(" AND ") : ""),
          ...(postgres ? [session] : []),
          ...args,
        ];
      };
      return {
        init,
        select: (
          columns: string,
          condition = "",
          tail = "",
          ...args: Contracts.SqlValue[]
        ): Contracts.Statement => {
          const statement = where("SELECT " + columns + " FROM ", condition, ...args);
          statement[0] += tail;
          return statement;
        },
        remove: (condition = "", ...args: Contracts.SqlValue[]) =>
          where("DELETE FROM ", condition, ...args),
        update: (column: string, value: string | null, id: string): Contracts.Statement => [
          "UPDATE " +
            table +
            " SET " +
            column +
            "=? WHERE id=?" +
            (postgres ? " AND session=?" : ""),
          value,
          id,
          ...(postgres ? [session] : []),
        ],
        insert: (
          columns: string,
          conflict: string,
          ...args: Contracts.SqlValue[]
        ): Contracts.Statement => {
          const params = postgres ? [session, ...args] : args;
          return [
            "INSERT INTO " +
              table +
              " (" +
              (postgres ? "session," : "") +
              columns +
              ") VALUES (" +
              params.map(() => "?").join(",") +
              ")" +
              conflict,
            ...params,
          ];
        },
        execute: async (operation: string, statement: Contracts.Statement) =>
          (
            await sql.transaction(
              "store",
              operation,
              [...init, statement],
              postgres && statement[0].startsWith("SELECT ") ? "read" : undefined,
            )
          ).at(-1)!,
      };
    }
    const historyRows = rows("history", "seq INTEGER PRIMARY KEY, item TEXT NOT NULL");
    // The last history entry before a turn's own, and how many it added.
    const turns = rows(
      "turns",
      "id TEXT PRIMARY KEY, outcome TEXT NOT NULL, start INTEGER NOT NULL, size INTEGER NOT NULL",
    );
    const messages = rows("inbox", "id TEXT UNIQUE, prompt TEXT, model TEXT, steer TEXT");
    // A message's images and PDFs, split so that each part fits the host's value limit.
    const media = rows(
      "media",
      "id TEXT NOT NULL, part INTEGER NOT NULL, data TEXT NOT NULL, PRIMARY KEY(id,part)",
    );
    const receipts = rows(
      "calls",
      "id TEXT PRIMARY KEY, turn TEXT, name TEXT, context TEXT, receipt TEXT",
    );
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
      host: postgres ? sql : host,
      history: history(),
      inbox: inbox(),
      calls: calls(),
      remove: async (name: string) => {
        const drops: Contracts.Statement[] = [];
        if (postgres) {
          drops.push(
            historyRows.remove(),
            turns.remove(),
            messages.remove(),
            media.remove(),
            receipts.remove(),
            forgetLog(id),
          );
        } else {
          const [, names] = await run([
            "SELECT name FROM sqlite_master WHERE type='table' AND name GLOB ?",
            prefix + "*",
          ]);
          for (const [name] of names!) {
            if (typeof name !== "string" || !/^\w+$/.test(name) || !name.startsWith(prefix))
              throw new Error("Invalid GateLog table");
            drops.push(["DROP TABLE IF EXISTS " + name]);
          }
        }
        await run(...drops, forget(name, id));
      },
    };
    function history() {
      const page = async (
        after: number | undefined,
        limit: number,
        desc: boolean,
      ): Promise<SessionEntry[]> => {
        const [rows] = await sql.transaction(
          "store",
          "history",
          [
            historyRows.select(
              "seq,item",
              desc ? "seq < ?" : "seq > ?",
              desc ? " ORDER BY seq DESC LIMIT ?" : " ORDER BY seq ASC LIMIT ?",
              after ?? (desc ? Number.MAX_SAFE_INTEGER : 0),
              limit,
            ),
          ],
          "read",
        );
        return rows!.map(([seq, item]) => ({
          seq: Number(seq),
          item: JSON.parse(item as string) as SessionItem,
        }));
      };
      return {
        // A turn and its checkpoint commit together. GateLog offsets can change after reopening.
        commit: async (
          entries: SessionEntry[],
          key: string,
          checkpoint: string,
          size: number,
          { request_id, status, error }: Outcome,
          recover: boolean,
          /** The messages it was steered with and read. */
          steered: readonly string[],
        ) => {
          const statements: Contracts.Statement[] = [
            ...historyRows.init,
            ...turns.init,
            ...(entries[0]?.seq === 1 ? [historyRows.remove()] : []),
            ...entries.map(({ seq, item }) =>
              historyRows.insert("seq,item", "", seq, JSON.stringify(item)),
            ),
            // Nanocode's log forgets a message it was steered with, and a retry of one would
            // be a turn of its own. Its answer is that of the turn that read it.
            ...[request_id, ...steered].map((id) =>
              turns.insert(
                "id,outcome,start,size",
                "",
                id,
                JSON.stringify({ request_id: id, status, error } satisfies Outcome),
                size,
                entries.length,
              ),
            ),
            ["UPDATE alchemy_nanocode SET value=? WHERE key=?", checkpoint, entity + key],
            ...media.init,
            ...[request_id, ...steered].flatMap(taken),
          ];
          if (recover) statements.push(receipts.remove("turn=? AND receipt IS NULL", request_id));
          await sql.transaction("store", "checkpoint", statements);
        },
        page,
        /** A committed turn, whether or not Nanocode's log still has it. */
        turn: async (id: string) => {
          const [row] = await turns.execute(
            "history",
            turns.select("outcome,start,size", "id=?", "", id),
          );
          if (!row) return;
          return {
            outcome: JSON.parse(row[0] as string) as Outcome,
            entries: await page(Number(row[1]), Number(row[2]), false),
          };
        },
      };
    }
    /** Forget a message that a turn holds now. */
    function taken(request: string) {
      return [messages.remove("id=?", request), media.remove("id=?", request)];
    }
    function calls() {
      const execute = (statement: Contracts.Statement) => receipts.execute("calls", statement);
      return {
        begin: async (turn: string, name: string, context: Contracts.ToolCallContext) => {
          const inserted = await execute(
            receipts.insert(
              "id,turn,name,context",
              " ON CONFLICT DO NOTHING RETURNING id",
              context.call_id,
              turn,
              name,
              JSON.stringify(context),
            ),
          );
          if (inserted.length) return true;
          const matching = await execute(
            receipts.select(
              "context",
              "id=? AND turn=? AND name=?",
              "",
              context.call_id,
              turn,
              name,
            ),
          );
          if (!matching.length) throw new Error("Nanocode reused a tool call ID");
          if (matching[0]![0] === null) throw new Error("Tool already failed");
          return false;
        },
        // Keep the ID reserved until the turn commits, but never reconcile a returned error.
        failed: (id: string) => execute(receipts.update("context", null, id)),
        receipt: (id: string, result: string) => execute(receipts.update("receipt", result, id)),
        list: async () =>
          (await execute(receipts.select("name, context, receipt", "context IS NOT NULL"))).map(
            ([name, context, receipt]) => ({
              name: name as string,
              context: JSON.parse(context as string) as Contracts.ToolCallContext,
              receipt: typeof receipt === "string" ? receipt : undefined,
            }),
          ),
      };
    }
    function inbox() {
      const execute = (statement: Contracts.Statement) => messages.execute("inbox", statement);
      const entry = (
        request: string,
        text: string,
        model?: string,
        /** The running turn a steered message is for. */
        steer?: string,
      ) =>
        messages.insert(
          "id,prompt,model,steer",
          " ON CONFLICT DO NOTHING",
          request,
          text,
          model ?? null,
          steer ?? null,
        );
      return {
        /** Whether the host stores this entry in one statement. */
        fits: (...args: Parameters<typeof entry>) => {
          if (sql.value_limit === undefined) return true;
          const encoder = new TextEncoder();
          const [, ...values] = entry(...args);
          const bytes = values.reduce<number>(
            (total, value) =>
              total + (typeof value === "string" ? encoder.encode(value).byteLength : 0),
            0,
          );
          return bytes <= sql.value_limit;
        },
        pending: async () => (await execute(messages.select("1", "", " LIMIT 1"))).length > 0,
        add: async (
          request: string,
          text: string,
          { model, steer, media: attached }: { model?: string; steer?: string; media?: Media } = {},
        ) => {
          const parts: Contracts.Statement[] = [];
          if (attached) {
            // Data URLs and their file names are ASCII. Half the limit leaves room for the keys.
            const data = JSON.stringify(attached);
            const size = Math.floor((sql.value_limit ?? Infinity) / 2);
            for (let at = 0; at < data.length; at += size)
              parts.push(
                media.insert(
                  "id,part,data",
                  " ON CONFLICT DO NOTHING",
                  request,
                  parts.length,
                  data.slice(at, at + size),
                ),
              );
          }
          await sql.transaction("store", "inbox", [
            ...messages.init,
            ...media.init,
            entry(request, text, model, steer),
            ...parts,
          ]);
        },
        clear: async (request: string) =>
          sql.transaction("store", "inbox", [...messages.init, ...media.init, ...taken(request)]),
        list: async () => {
          const found = await execute(
            messages.select("id,prompt,model,steer", "", " ORDER BY rowid"),
          );
          return found.map(([id, text, model, steer]) => ({
            id: id as string,
            text: text as string,
            model: typeof model === "string" ? model : undefined,
            steer: typeof steer === "string" ? steer : undefined,
          }));
        },
        /** What a stored message carries beside its text. */
        media: async (request: string): Promise<Media | undefined> => {
          const parts = await media.execute(
            "inbox",
            media.select("data", "id=?", " ORDER BY part", request),
          );
          return parts.length
            ? JSON.parse(parts.map(([data]) => data as string).join(""))
            : undefined;
        },
      };
    }
  };
  return {
    values,
    tables,
    /** Store a new session, with who it acts as. */
    create: (name: string, entry: string, as?: string) =>
      write(put("session:" + name, entry), ...(as === undefined ? [] : [put("as:" + name, as)])),
    /** Remove what is kept under the name of a session that was never opened. */
    forget: (name: string) => write(forget(name)),
  };
}

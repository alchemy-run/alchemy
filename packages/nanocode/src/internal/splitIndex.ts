import type { HistoryOptions, SessionEntry } from "@alchemy.run/ai/Session";
import type { NativeDurableObjectState } from "alchemy/Workers/Workerd/DurableObjectState";
import type { Contracts } from "nanocode-ts";
import type { RequestIds } from "./history.ts";
import { SplitLog, type Checkpoint } from "./splitLog.ts";

export interface Snapshot {
  checkpoint: Checkpoint;
  entries: SessionEntry[];
  next?: number;
  completed?: string[];
  steers?: string[];
  /** The session's model, and the context window an Effect model declares. */
  model?: string;
  contextWindow?: number;
  generation?: string;
}
type Head = { generation: string; cursor: number };
export interface Append {
  head: Head;
  events: Contracts.LoggedEvent[];
  history?: HistoryOptions;
  /** Also list the finished requests and the steers with the last page, for a reader that goes on to follow the log. */
  completed?: boolean;
}

type Saved = { generation: string; checkpoint?: Checkpoint };

/** The transcript's first row, which names the session's generation. */
function saved(sql: NativeDurableObjectState["storage"]["sql"]): Saved | undefined {
  sql.exec(
    "CREATE TABLE IF NOT EXISTS alchemy_transcript (seq INTEGER PRIMARY KEY, body TEXT NOT NULL)",
  );
  const row = sql
    .exec<{ body: string }>("SELECT body FROM alchemy_transcript WHERE seq=0")
    .toArray()[0];
  return row && JSON.parse(row.body);
}

/**
 * What tells a session from another that reused its key, also before its first turn.
 * The SDK deletes the object's SQLite database with the session, and this with it.
 */
export function generationOf({ sql }: NativeDurableObjectState["storage"]): string {
  const known = saved(sql)?.generation;
  if (known !== undefined) return known;
  const generation = crypto.randomUUID();
  sql.exec("INSERT INTO alchemy_transcript VALUES (0,?)", JSON.stringify({ generation }));
  return generation;
}

/** Request IDs in a table of their own, each looked up when an event names it. */
function requestIds(
  sql: NativeDurableObjectState["storage"]["sql"],
  table: "alchemy_completed" | "alchemy_steers",
): RequestIds & { all: () => string[] } {
  sql.exec(`CREATE TABLE IF NOT EXISTS ${table} (request TEXT PRIMARY KEY)`);
  const read = new Map<string, boolean>();
  return {
    has: (id) => {
      const known =
        read.get(id) ?? sql.exec(`SELECT 1 FROM ${table} WHERE request=?`, id).toArray().length > 0;
      read.set(id, known);
      return known;
    },
    add: (id) => {
      sql.exec(`INSERT INTO ${table} VALUES (?)`, id);
      read.set(id, true);
    },
    all: () =>
      sql
        .exec<{ request: string }>(`SELECT request FROM ${table}`)
        .toArray()
        .map(({ request }) => request),
  };
}

/**
 * The generation fences pages that a runner read before deletion but delivers
 * afterwards. Undefined once the session they were read from is gone.
 */
export function index(storage: NativeDurableObjectState["storage"], append?: Append) {
  return storage.transactionSync(() => {
    const sql = storage.sql;
    const generation = generationOf(storage);
    const finished = requestIds(sql, "alchemy_completed");
    const steers = requestIds(sql, "alchemy_steers");
    if (append && generation !== append.head.generation) return;
    const log = new SplitLog(undefined, saved(sql)?.checkpoint, finished, steers);
    const previous = log.cursor;
    for (const event of append?.events ?? []) {
      for (const update of log.accept(event)) {
        if (update.type === "item")
          sql.exec(
            "INSERT INTO alchemy_transcript VALUES (?,?)",
            update.seq,
            JSON.stringify(update.item),
          );
      }
    }
    const checkpoint = log.checkpoint();
    if (previous !== log.cursor)
      sql.exec(
        "INSERT OR REPLACE INTO alchemy_transcript VALUES (0,?)",
        JSON.stringify({ generation, checkpoint }),
      );
    const head = { generation, cursor: log.cursor };
    const history = append?.history;
    if (!history) return { head };
    const { order, after, take = 50 } = history;
    const desc = order === "desc";
    const entries =
      take === 0
        ? []
        : sql
            .exec<{ seq: number; body: string }>(
              desc
                ? "SELECT seq,body FROM alchemy_transcript WHERE seq>0 AND seq<? ORDER BY seq DESC LIMIT ?"
                : "SELECT seq,body FROM alchemy_transcript WHERE seq>? ORDER BY seq LIMIT ?",
              after ?? (desc ? Number.MAX_SAFE_INTEGER : 0),
              take + 1,
            )
            .toArray()
            .map(({ seq, body }): SessionEntry => ({ seq, item: JSON.parse(body) }));
    const next = entries.length > take ? entries[take - 1]?.seq : undefined;
    const known =
      append.completed && next === undefined
        ? { completed: finished.all(), steers: steers.all() }
        : undefined;
    return { head, snapshot: { checkpoint, entries: entries.slice(0, take), next, ...known } };
  });
}

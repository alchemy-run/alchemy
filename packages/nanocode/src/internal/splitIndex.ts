import type { HistoryOptions, SessionEntry } from "@alchemy.run/ai/Session";
import type { NativeDurableObjectState } from "alchemy/Workers/Workerd/DurableObjectState";
import type { Contracts } from "nanocode-ts";
import { agentEvent } from "./history.ts";
import { SplitLog, childSequence, type Checkpoint } from "./splitLog.ts";

export interface Snapshot {
  checkpoint: Checkpoint;
  entries: SessionEntry[];
  next?: number;
}
type Head = { generation: string; cursor: number };
export interface Append {
  head: Head;
  events: Contracts.LoggedEvent[];
  history?: HistoryOptions;
}

// The SDK deletes the object's SQLite database with the session. A generation
// also fences pages that a runner read before deletion but delivers afterwards.
export function index(storage: NativeDurableObjectState["storage"], append?: Append) {
  return storage.transactionSync(() => {
    const sql = storage.sql;
    sql.exec(
      "CREATE TABLE IF NOT EXISTS alchemy_transcript (seq INTEGER PRIMARY KEY, body TEXT NOT NULL)",
    );
    sql.exec("CREATE TABLE IF NOT EXISTS alchemy_completed (request TEXT PRIMARY KEY)");
    const row = sql
      .exec<{ body: string }>("SELECT body FROM alchemy_transcript WHERE seq=0")
      .toArray()[0];
    const saved: { generation: string; checkpoint: Checkpoint } | undefined =
      row && JSON.parse(row.body);
    const generation = saved?.generation ?? crypto.randomUUID();
    if (append && generation !== append.head.generation)
      throw new Error("Nanocode session was deleted");
    const log = new SplitLog(undefined, saved?.checkpoint);
    const previous = log.cursor;
    const finished = new Map<string, boolean>();
    for (const event of append?.events ?? []) {
      if (event.seq <= log.cursor || event.seq >= childSequence) continue;
      // GateLog can republish a completed turn at new offsets when it reopens.
      const id = event.request_id;
      if (id) {
        if (!finished.has(id))
          finished.set(
            id,
            sql.exec("SELECT 1 FROM alchemy_completed WHERE request=?", id).toArray().length > 0,
          );
        if (finished.get(id)) {
          log.cursor = event.seq;
          continue;
        }
        const agent = agentEvent(event);
        if (agent?.type === "run.completed" || agent?.type === "run.failed") {
          sql.exec("INSERT INTO alchemy_completed VALUES (?)", id);
          finished.set(id, true);
        }
      }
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
    if (!saved || previous !== log.cursor)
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
    return { head, snapshot: { checkpoint, entries: entries.slice(0, take), next } };
  });
}

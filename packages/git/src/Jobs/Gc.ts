import zlib from "node:zlib";
import type * as cf from "@cloudflare/workers-types";
import { RuntimeContext } from "alchemy/RuntimeContext";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
/**
 * Garbage collection of unreachable objects (DESIGN §22.22).
 *
 * Removing history (deleting a branch, force-pushing over it) leaves its
 * objects in the repository: rows in SQLite, oversize objects and pack
 * entries in R2. This job finds the objects no ref can reach and removes
 * them, in phases that each run in bounded slices across alarms:
 *
 * 1. **mark** — every object reachable from every ref (and every merged
 *    pull's merge commit) is recorded in `gc_mark`. The walk's frontier is
 *    the `gc_queue` table, not memory, so a repository of any size marks in
 *    a bounded heap: a slice pops a few hundred oids, inflates the trees and
 *    tags among them, and queues their children. Commits come from the
 *    commit graph (`commits`, `commit_parents`), not from parsing.
 * 2. **candidates** — every live object not marked is recorded in
 *    `gc_candidates` with the time it was first seen unreachable. An object
 *    already a candidate keeps its time; a marked one is dropped.
 * 3. **protect** — walks from every candidate not yet due (first seen
 *    unreachable less than the grace period ago, or since the oldest push
 *    still staging started) into `gc_keep`: what a recent object reaches is
 *    kept as long as it is, whatever its own first-seen time (git keeps
 *    recent objects' closures the same way).
 * 4. **barrier** — waits for every push that started before the candidate
 *    list was complete to commit or abort (see "races" below).
 * 5. **sweep** — deletes, in synchronous batches, the due candidates
 *    still not marked and not kept.
 * 6. **repack** — rewrites each pack that the sweep left with dead bytes,
 *    streaming only the live entries into a new pack; the old one is
 *    deleted later.
 * 7. **reconcile** — lists the repository's R2 prefixes and queues blobs no
 *    row references (left by a crash or an aborted push) for deletion.
 * 8. **finish** — clears the mark tables and records what was freed.
 *
 * **The grace period.** An object is deleted only when two marks at least
 * the grace period apart (14 days by default, like `git gc`'s prune expiry)
 * both found it unreachable. A run that finds new candidates reports when a
 * follow-up could delete them (`GcRunSummary.nextAt`).
 *
 * **Triggers.** A run starts only when the host asks (`startGc`); the
 * engine never schedules one itself. A host that runs many repositories
 * picks which to collect and when (GitApprove: a central batch by need).
 * The alarm still advances a run in progress and deletes queued R2 keys.
 *
 * **Races** (the reason for every rule here):
 *
 * - *A ref moves while the mark runs.* Each sweep batch runs in one
 *   synchronous transaction that first re-marks from every ref tip and
 *   merge commit that is not yet marked ({@link catchUpSync}). A tip moved
 *   by a push or a REST write is therefore marked, with everything it
 *   reaches, before anything is deleted; the batch and the ref write cannot
 *   interleave. When the catch-up meets a tree it cannot read synchronously
 *   (an oversize tree in R2) or grows too large, it queues the rest and the
 *   job marks asynchronously before sweeping again.
 * - *A push reuses an old, unreachable object* (git's "freshening"): a
 *   pack that carries an object the repository already has is
 *   deduplicated against the existing row, and a pack's trees and commits
 *   may point at objects the client did not send. Both paths drop the
 *   object from `gc_candidates` in the same transaction that relies on it
 *   ({@link freshenSync}: staging a batch, and the connectivity check). A
 *   candidate that was deleted first is simply missing, and the push is
 *   refused with git's `missing necessary objects` (the client retries
 *   with the object); a push that relied on it first keeps it, and
 *   everything it reaches, out of this run's sweep (the freshened object is
 *   queued for marking). One the sweep in progress may already have partly
 *   deleted ({@link GC_SWEEP_CUTOFF_KEY}) is reported missing instead, a
 *   REST ref write refuses it, and a push whose pack carries it adopts the
 *   row rather than keep it (ObjectStore.ts `freshenStagedSync`).
 * - *A push started before an object (again) became a candidate* could
 *   have deduplicated against it with nothing taking it off the list later:
 *   candidates first seen since the oldest push staging when the protect
 *   phase starts began are not due, and keep their closures (a push staging
 *   for over {@link GC_STAGING_TTL_MS} has crashed), and the barrier waits
 *   for such pushes so the sweep can catch up their tips.
 * - *A fetch or bundle cut planned before an object was deleted* still
 *   reads from R2: pack and oversize-object bytes are deleted
 *   {@link GC_DELETE_DELAY_MS} after the rows that referenced them, and
 *   only after re-checking that no row references them again. Every write
 *   of an oversize object has a key of its own, so a later copy is never
 *   under a key queued for an earlier one.
 * - *Forks* copy their parent's rows, and the copies point at the parent's
 *   R2 bytes. While a repository has forks, the R2 keys its GC frees stay
 *   queued (rows are still deleted: the fork has its own copies), and are
 *   deleted once it has none.
 */
import {
  BlobStoreError as BlobStoreErrorClass,
  type BlobStoreError,
  type BlobStoreShape,
} from "../BlobStore.ts";
import {
  bytesToHex,
  encodeTypeSize,
  makeSha1,
  type PackEntryType,
} from "../Protocol/ObjectCodec.ts";
import { StoreError } from "../Protocol/Store.ts";
import {
  incomingPrefix,
  objectsPrefix,
  oidOfObjectKey,
  packKey,
  packIdOfKey,
  packKeyOf,
  packsPrefix,
  WIRE_PACK_PREFIX,
} from "../Store/Keys.ts";
import { LIVE_OBJECTS } from "../Store/ObjectStore.ts";
import type { SqlClient } from "../Store/Sql.ts";

// ─────────────────────────────────────────────────────────────────────────────
// Tunables
// ─────────────────────────────────────────────────────────────────────────────

/** Default grace period: an object is deleted only after this long unreachable. */
export const GC_DEFAULT_GRACE_MS = 14 * 24 * 60 * 60 * 1000;
/**
 * A candidate a run kept past its grace period (reached from a recent one,
 * or newer than a push then staging) is due again no sooner than this
 * after the run (the summary's `nextAt`).
 */
export const GC_MIN_SPACING_MS = 6 * 60 * 60 * 1000;
/** R2 bytes are deleted this long after the rows that referenced them. */
export const GC_DELETE_DELAY_MS = 60 * 60 * 1000;
/** Unreferenced R2 blobs younger than this are left alone by reconciliation. */
export const GC_RECONCILE_MIN_AGE_MS = 24 * 60 * 60 * 1000;
/** Oids popped from the mark queue per batch. */
export const GC_MARK_BATCH = 256;
/** Compressed tree bytes inflated per mark batch (bounds the batch's heap). */
export const GC_MARK_BATCH_BYTES = 4 * 1024 * 1024;
/** Objects scanned per candidate batch. */
export const GC_CANDIDATE_BATCH = 2_000;
/** Objects deleted per sweep transaction. */
export const GC_SWEEP_BATCH = 256;
/** Objects the synchronous catch-up may mark before it defers to the async mark. */
export const GC_CATCHUP_BUDGET = 4_000;
/** Wall time one alarm spends on GC before re-arming (requests interleave between batches). */
export const GC_SLICE_MS = 5_000;
/** ... and at most this many batches. */
export const GC_SLICE_BATCHES = 64;
/** A pack is rewritten when at least this many of its bytes are dead ... */
export const GC_REPACK_MIN_DEAD_BYTES = 1024 * 1024;
/** ... and at least this fraction of it. */
export const GC_REPACK_MIN_DEAD_FRACTION = 0.1;
/** Bytes read per ranged R2 GET while rewriting a pack (the rewrite's heap bound). */
export const GC_REWRITE_WINDOW = 8 * 1024 * 1024;
/** Rows loaded per page while rewriting a pack. */
export const GC_REWRITE_PAGE = 2_000;
/**
 * A push staging for longer than this has crashed: the staging GC reaps it
 * (RepoObject `STAGING_TTL_MS`), so it no longer holds candidates back.
 */
export const GC_STAGING_TTL_MS = 24 * 60 * 60 * 1000;

// ─────────────────────────────────────────────────────────────────────────────
// State
// ─────────────────────────────────────────────────────────────────────────────

export type GcPhase =
  | "mark"
  | "candidates"
  | "protect"
  | "barrier"
  | "sweep"
  | "repack"
  | "reconcile";

/**
 * `config` key holding the cutoff of the sweep in progress (absent when no
 * sweep is running): a candidate first seen unreachable at or before it may
 * already be partly deleted. Read synchronously by {@link freshenSync}'s
 * callers, which must not make such an object reachable again.
 */
export const GC_SWEEP_CUTOFF_KEY = "gc_sweep_cutoff";

/** What a run has done so far (and, once finished, in total). */
export interface GcStats {
  /** Objects marked reachable. */
  marked: number;
  /** Unreachable objects found by this run's mark. */
  unreachable: number;
  /** Unreachable objects kept because they have not been unreachable for the grace period. */
  deferred: number;
  /** Objects deleted. */
  deletedObjects: number;
  /** Compressed bytes of the deleted objects, wherever they were stored. */
  deletedBytes: number;
  /** Of which in SQLite rows. */
  deletedRowBytes: number;
  /** Packs rewritten without their dead entries. */
  packsRewritten: number;
  /** R2 bytes the rewrites and deletions free (once the queued deletes run). */
  r2BytesFreed: number;
  /** Unreferenced R2 blobs found by reconciliation. */
  orphanBlobs: number;
  /** SQLite database size when the run started and when it finished. */
  databaseBytesBefore: number;
  databaseBytesAfter: number;
}

/** A run in progress (config `gc_state`). */
export interface GcRunState {
  readonly runId: string;
  readonly reason: string;
  readonly startedAt: number;
  readonly graceMs: number;
  phase: GcPhase;
  /** Set when the candidate list was complete (the barrier's horizon). */
  candidatesAt?: number;
  /**
   * Candidates first seen unreachable at or before this time are due (set
   * when the protect phase starts: `now - graceMs`, and before the oldest
   * push then staging started). Later ones, and everything they reach, are
   * kept this run.
   */
  cutoff?: number;
  /** Keyset cursor of the candidate scan. */
  cursor?: string;
  /** Packs to consider for rewriting, and how far the repack has got. */
  packs?: Array<string>;
  /** After an async catch-up mark, go straight back to the sweep. */
  resumeSweep?: boolean;
  stats: GcStats;
}

/** The last finished run (config `gc_last`). */
export interface GcRunSummary {
  readonly runId: string;
  readonly reason: string;
  readonly startedAt: number;
  readonly finishedAt: number;
  readonly graceMs: number;
  readonly stats: GcStats;
  /** When a run could delete the candidates this one deferred (null: none). */
  readonly nextAt: number | null;
}

/** One R2 key queued for deletion (config `gc_pending_delete`). */
export interface PendingDelete {
  readonly key: string;
  /** Not deleted before this time. */
  readonly after: number;
  /** Bytes it frees (reported, not used for decisions). */
  readonly size: number;
  /** `pack` keys are re-checked by pack id, `object` keys by oid before deletion. */
  readonly ref:
    | { readonly kind: "pack"; readonly packId: string }
    | { readonly kind: "object"; readonly oid: string }
    | { readonly kind: "orphan" };
}

export const emptyStats = (databaseBytes: number): GcStats => ({
  marked: 0,
  unreachable: 0,
  deferred: 0,
  deletedObjects: 0,
  deletedBytes: 0,
  deletedRowBytes: 0,
  packsRewritten: 0,
  r2BytesFreed: 0,
  orphanBlobs: 0,
  databaseBytesBefore: databaseBytes,
  databaseBytesAfter: databaseBytes,
});

// ─────────────────────────────────────────────────────────────────────────────
// Object parsing (synchronous, allocation-light)
// ─────────────────────────────────────────────────────────────────────────────

const COMMIT = 1;
const TREE = 2;
const BLOB = 3;
const TAG = 4;

/** Child oids of a tree's content, skipping gitlinks (submodule commits live elsewhere). */
export const treeChildren = (content: Uint8Array, out: Array<string>): void => {
  let at = 0;
  while (at < content.length) {
    const space = content.indexOf(0x20, at);
    if (space < 0) throw new Error("tree: entry without a mode");
    const nul = content.indexOf(0, space + 1);
    if (nul < 0 || nul + 21 > content.length) throw new Error("tree: truncated entry");
    // 160000 = gitlink.
    const gitlink = space - at === 6 && content[at] === 0x31 && content[at + 1] === 0x36;
    if (!gitlink) out.push(bytesToHex(content.subarray(nul + 1, nul + 21)));
    at = nul + 21;
  }
};

const decoder = new TextDecoder();

/** `object <oid>` of a tag; `tree` and `parent` lines of a commit. */
const headerOids = (content: Uint8Array, keys: ReadonlyArray<string>, out: Array<string>): void => {
  // Headers end at the first blank line; they are ASCII.
  for (let at = 0; at < content.length;) {
    const newline = content.indexOf(10, at);
    if (newline === at) break;
    const line = decoder.decode(content.subarray(at, newline < 0 ? content.length : newline));
    at = newline < 0 ? content.length : newline + 1;
    const space = line.indexOf(" ");
    if (space < 0) continue;
    if (keys.includes(line.slice(0, space))) {
      const oid = line.slice(space + 1, space + 41);
      if (/^[0-9a-f]{40}$/.test(oid)) out.push(oid);
    }
  }
};

interface MarkRow extends Record<string, string | number | ArrayBuffer | null> {
  readonly oid: string;
  readonly type: number;
  readonly location: string;
  readonly zsize: number;
  readonly zdata: ArrayBuffer | null;
}

/**
 * The children of one object, read synchronously, or `undefined` when its
 * bytes are not in SQLite (an oversize tree in R2) and the caller must read
 * them asynchronously.
 */
const childrenSync = (raw: cf.SqlStorage, row: MarkRow, out: Array<string>): boolean => {
  if (row.type === BLOB) return true;
  if (row.type === COMMIT) {
    const commit = raw
      .exec<{ tree: string }>(`SELECT tree FROM commits WHERE oid = ?`, row.oid)
      .toArray()[0];
    if (commit !== undefined) {
      out.push(commit.tree);
      for (const parent of raw
        .exec<{ parent: string }>(`SELECT parent FROM commit_parents WHERE oid = ?`, row.oid)
        .toArray())
        out.push(parent.parent);
      return true;
    }
  }
  if (row.location !== "row" || row.zdata === null) return false;
  const content = new Uint8Array(zlib.inflateSync(new Uint8Array(row.zdata)));
  if (row.type === TREE) treeChildren(content, out);
  else if (row.type === COMMIT) headerOids(content, ["tree", "parent"], out);
  else if (row.type === TAG) headerOids(content, ["object"], out);
  return true;
};

/** Children from content read asynchronously (the oversize-tree path). */
export const childrenOfContent = (type: number, content: Uint8Array, out: Array<string>): void => {
  if (type === TREE) treeChildren(content, out);
  else if (type === COMMIT) headerOids(content, ["tree", "parent"], out);
  else if (type === TAG) headerOids(content, ["object"], out);
};

// ─────────────────────────────────────────────────────────────────────────────
// Synchronous pieces (called inside other transactions)
// ─────────────────────────────────────────────────────────────────────────────

/** Roots that are not yet marked: ref tips and merged pulls' merge commits. */
const unmarkedRoots = (raw: cf.SqlStorage): Array<string> =>
  raw
    .exec<{ oid: string }>(
      `SELECT oid FROM refs r WHERE NOT EXISTS (SELECT 1 FROM gc_mark m WHERE m.oid = r.oid)
       UNION
       SELECT merge_commit AS oid FROM pulls p
        WHERE merge_commit IS NOT NULL
          AND NOT EXISTS (SELECT 1 FROM gc_mark m WHERE m.oid = p.merge_commit)`,
    )
    .toArray()
    .map((row) => row.oid);

/**
 * Oids of `oids` already marked (`gc_mark`), or, with `keep`, marked or
 * kept (`gc_keep`, the closure of recent unreachable objects).
 */
const markedAmong = (
  raw: cf.SqlStorage,
  oids: ReadonlyArray<string>,
  keep = false,
): Set<string> => {
  const marked = new Set<string>();
  for (let at = 0; at < oids.length; at += 49) {
    const part = oids.slice(at, at + 49);
    const list = part.map(() => "?").join(", ");
    for (const row of raw
      .exec<{ oid: string }>(
        keep
          ? `SELECT oid FROM gc_mark WHERE oid IN (${list}) UNION SELECT oid FROM gc_keep WHERE oid IN (${list})`
          : `SELECT oid FROM gc_mark WHERE oid IN (${list})`,
        ...part,
        ...(keep ? part : []),
      )
      .toArray())
      marked.add(row.oid);
  }
  return marked;
};

const insertMany = (
  raw: cf.SqlStorage,
  table: "gc_mark" | "gc_keep" | "gc_queue",
  oids: ReadonlyArray<string>,
) => {
  for (let at = 0; at < oids.length; at += 100) {
    const part = oids.slice(at, at + 100);
    raw.exec(
      `INSERT OR IGNORE INTO ${table} (oid) VALUES ${part.map(() => "(?)").join(", ")}`,
      ...part,
    );
  }
};

function* readMarkRows(raw: cf.SqlStorage, oids: ReadonlyArray<string>): Generator<MarkRow> {
  for (let at = 0; at < oids.length; at += 100) {
    const part = oids.slice(at, at + 100);
    // Any row, staged or not: a committed push's rows keep `staged_push`
    // until its deferred flip, and a ref can only point at committed ones.
    yield* raw.exec<MarkRow>(
      `SELECT oid, type, location, zsize, CASE WHEN type = 3 THEN NULL ELSE zdata END AS zdata
           FROM objects WHERE oid IN (${part.map(() => "?").join(", ")})`,
      ...part,
    );
  }
}

/**
 * Marks everything reachable from the unmarked roots, synchronously, given
 * that everything already marked has its closure marked (the mark queue is
 * empty). Returns false when it stopped early — an object whose bytes are
 * not in SQLite, or more than {@link GC_CATCHUP_BUDGET} objects — after
 * queueing what is left; the caller must drain the queue before deleting.
 */
export const catchUpSync = (
  raw: cf.SqlStorage,
): { readonly complete: boolean; readonly marked: number } => {
  let frontier = unmarkedRoots(raw);
  let marked = 0;
  while (frontier.length > 0) {
    const already = markedAmong(raw, frontier);
    const todo = Array.from(new Set(frontier.filter((oid) => !already.has(oid))));
    if (todo.length === 0) break;
    if (marked + todo.length > GC_CATCHUP_BUDGET) {
      insertMany(raw, "gc_queue", todo);
      return { complete: false, marked };
    }
    const next: Array<string> = [];
    const rows = readMarkRows(raw, todo);
    const deferred: Array<string> = [];
    const done: Array<string> = [];
    for (const row of rows) {
      if (childrenSync(raw, row, next)) done.push(row.oid);
      else deferred.push(row.oid);
    }
    // Objects the repository does not have (a shallow boundary) are not
    // marked: there is nothing to keep.
    insertMany(raw, "gc_mark", done);
    marked += done.length;
    if (deferred.length > 0) {
      insertMany(raw, "gc_queue", [...deferred, ...next]);
      return { complete: false, marked };
    }
    frontier = next;
  }
  return { complete: true, marked };
};

// ─────────────────────────────────────────────────────────────────────────────
// The job
// ─────────────────────────────────────────────────────────────────────────────

/** Dependencies of {@link stepGc}. */
export interface GcJobOptions {
  readonly repoId: string;
  readonly sql: SqlClient;
  readonly blobs: BlobStoreShape;
  /** The repository's forks (any fork row, live or being deleted). */
  readonly forkCount: Effect.Effect<number, StoreError>;
  /** Reads an object's content whatever its location (the oversize-tree path). */
  readonly readContent: (oid: string) => Effect.Effect<Uint8Array, StoreError>;
  /** Pushes staged and not yet committed or aborted, by start time (ms). */
  readonly stagingSince: () => Effect.Effect<number | undefined, StoreError>;
  /** The DO's SQLite size. */
  readonly databaseSize: () => number;
  /** Called after every sweep batch that deleted something. */
  readonly onDeleted?: (() => void) | undefined;
  readonly now: () => number;
  /** Overrides {@link GC_REPACK_MIN_DEAD_BYTES} (tests). */
  readonly repackMinDeadBytes?: number | undefined;
}

const runR2 =
  (what: string) =>
  <A>(effect: Effect.Effect<A, BlobStoreError, RuntimeContext>): Effect.Effect<A, StoreError> =>
    effect.pipe(
      Effect.mapError((error) => StoreError.make({ reason: `${what}: ${error.reason}` })),
      Effect.provide(RuntimeContext.phantom),
    );

/** Lets queued requests run between batches (the DO serves pushes meanwhile). */
const yieldToRequests = Effect.promise(
  () => new Promise<void>((resolve) => setTimeout(resolve, 0)),
);

/**
 * Starts a run: clears the mark tables and queues the roots. The caller
 * stores the returned state (config `gc_state`).
 */
export const beginGcRun = (
  options: Pick<GcJobOptions, "sql" | "now" | "databaseSize">,
  input: { readonly runId: string; readonly reason: string; readonly graceMs: number },
): Effect.Effect<GcRunState, StoreError> =>
  options.sql.transactionSync((raw) => {
    raw.exec(`DELETE FROM gc_mark`);
    raw.exec(`DELETE FROM gc_keep`);
    raw.exec(`DELETE FROM gc_queue`);
    raw.exec(`DELETE FROM config WHERE key = ?`, GC_SWEEP_CUTOFF_KEY);
    raw.exec(
      `INSERT OR IGNORE INTO gc_queue (oid)
           SELECT oid FROM refs
           UNION SELECT merge_commit FROM pulls WHERE merge_commit IS NOT NULL`,
    );
    return {
      runId: input.runId,
      reason: input.reason,
      startedAt: options.now(),
      graceMs: input.graceMs,
      phase: "mark",
      stats: emptyStats(options.databaseSize()),
    } satisfies GcRunState;
  });

/**
 * Pops and marks one batch of the queue. Returns false when the queue is
 * empty. In the protect phase the walk records into `gc_keep` instead of
 * `gc_mark`: the closure of recent unreachable objects, kept this run but
 * not reachable (so their candidates keep their first-seen times).
 */
const markBatch = (options: GcJobOptions, state: GcRunState): Effect.Effect<boolean, StoreError> =>
  Effect.gen(function* () {
    const { sql } = options;
    const keep = state.phase === "protect";
    const target = keep ? "gc_keep" : "gc_mark";
    const step = yield* sql.transactionSync((raw) => {
      const popped = raw
        .exec<{ oid: string }>(`SELECT oid FROM gc_queue LIMIT ?`, GC_MARK_BATCH)
        .toArray()
        .map((row) => row.oid);
      if (popped.length === 0) return { empty: true as const, async: [] as Array<MarkRow> };
      const already = markedAmong(raw, popped, keep);
      const todo = popped.filter((oid) => !already.has(oid));
      const children: Array<string> = [];
      const done: Array<string> = [];
      const async: Array<MarkRow> = [];
      const stay = new Set<string>();
      let inflated = 0;
      for (const row of readMarkRows(raw, todo)) {
        if (inflated > GC_MARK_BATCH_BYTES && row.type !== BLOB && row.zdata !== null) {
          // Over the batch's byte budget: stays queued for the next batch.
          stay.add(row.oid);
          continue;
        }
        if (row.zdata !== null) inflated += row.zsize;
        if (childrenSync(raw, row, children)) done.push(row.oid);
        else {
          // Read below. It leaves the queue only once it is marked, so a
          // failed read or a restart cannot drop it, and the closure under
          // it, from the walk.
          async.push(row);
          stay.add(row.oid);
        }
      }
      const finished = popped.filter((oid) => !stay.has(oid));
      for (let at = 0; at < finished.length; at += 100) {
        const part = finished.slice(at, at + 100);
        raw.exec(`DELETE FROM gc_queue WHERE oid IN (${part.map(() => "?").join(", ")})`, ...part);
      }
      insertMany(raw, target, done);
      if (!keep) state.stats.marked += done.length;
      if (children.length > 0) {
        const unique = Array.from(new Set(children));
        const marked = markedAmong(raw, unique, keep);
        insertMany(
          raw,
          "gc_queue",
          unique.filter((oid) => !marked.has(oid)),
        );
      }
      return { empty: false as const, async };
    });
    if (step.empty) return false;
    // Oversize trees (R2): read asynchronously, then mark.
    for (const row of step.async) {
      const content = yield* options.readContent(row.oid);
      const children: Array<string> = [];
      yield* Effect.try({
        try: () => childrenOfContent(row.type, content, children),
        catch: (error) => StoreError.make({ reason: `gc: ${row.oid}: ${String(error)}` }),
      });
      yield* sql.transactionSync((raw) => {
        insertMany(raw, target, [row.oid]);
        raw.exec(`DELETE FROM gc_queue WHERE oid = ?`, row.oid);
        const marked = markedAmong(raw, children, keep);
        insertMany(
          raw,
          "gc_queue",
          children.filter((oid) => !marked.has(oid)),
        );
      });
      if (!keep) state.stats.marked += 1;
    }
    return true;
  });

/** Records one page of unmarked live objects as candidates. Returns false at the end. */
const candidateBatch = (
  options: GcJobOptions,
  state: GcRunState,
): Effect.Effect<boolean, StoreError> =>
  options.sql.transactionSync((raw) => {
    const now = options.now();
    const page = raw
      .exec<{ oid: string }>(
        `SELECT oid FROM objects WHERE oid > ? ORDER BY oid LIMIT ?`,
        state.cursor ?? "",
        GC_CANDIDATE_BATCH,
      )
      .toArray();
    if (page.length === 0) {
      // Candidates now reachable again, or gone, are dropped.
      raw.exec(
        `DELETE FROM gc_candidates WHERE EXISTS (SELECT 1 FROM gc_mark m WHERE m.oid = gc_candidates.oid)`,
      );
      raw.exec(
        `DELETE FROM gc_candidates WHERE NOT EXISTS (SELECT 1 FROM objects o WHERE o.oid = gc_candidates.oid)`,
      );
      state.stats.unreachable =
        raw.exec<{ n: number }>(`SELECT COUNT(*) AS n FROM gc_candidates`).toArray()[0]?.n ?? 0;
      return false;
    }
    const first = state.cursor ?? "";
    const last = page[page.length - 1]!.oid;
    raw.exec(
      `INSERT OR IGNORE INTO gc_candidates (oid, first_seen)
         SELECT o.oid, ? FROM objects o
          WHERE o.oid > ? AND o.oid <= ? AND ${LIVE_OBJECTS}
            AND NOT EXISTS (SELECT 1 FROM gc_mark m WHERE m.oid = o.oid)`,
      now,
      first,
      last,
    );
    state.cursor = last;
    return true;
  });

interface Victim extends Record<string, string | number | null> {
  readonly oid: string;
  readonly type: number;
  readonly location: string;
  readonly zsize: number;
  readonly r2_key: string | null;
  readonly pack_id: string | null;
}

/**
 * One sweep transaction: catch up on moved refs, then delete up to
 * {@link GC_SWEEP_BATCH} candidates past the grace period. Returns
 * `"mark"` when the catch-up deferred to the async mark, `"done"` when no
 * candidate is due, else `"more"`.
 */
const sweepBatch = (
  options: GcJobOptions,
  state: GcRunState,
  pending: Array<PendingDelete>,
  dirtyPacks: Set<string>,
): Effect.Effect<"mark" | "done" | "more", StoreError> =>
  options.sql.transactionSync((raw) => {
    if (raw.exec(`SELECT 1 FROM gc_queue LIMIT 1`).toArray().length > 0) return "mark" as const;
    const caught = catchUpSync(raw);
    state.stats.marked += caught.marked;
    if (!caught.complete) return "mark" as const;
    const now = options.now();
    const cutoff = state.cutoff ?? now - state.graceMs;
    // From here until the run finishes, a candidate at or before the cutoff
    // may be partly deleted: callers of `freshenSync` must not make one
    // reachable again (ObjectStore.ts `doomedSync`).
    raw.exec(
      `INSERT OR REPLACE INTO config (key, value) VALUES (?, ?)`,
      GC_SWEEP_CUTOFF_KEY,
      String(cutoff),
    );
    // The cutoff already leaves out what a push staging when the protect
    // phase started may rely on (the protect phase in `stepGc`).
    const victims = raw
      .exec<Victim>(
        `SELECT o.oid, o.type, o.location, o.zsize, o.r2_key, o.pack_id
           FROM gc_candidates c JOIN objects o ON o.oid = c.oid
          WHERE c.first_seen <= ?
            AND ${LIVE_OBJECTS.replaceAll("staged_push", "o.staged_push")}
            AND NOT EXISTS (SELECT 1 FROM gc_mark m WHERE m.oid = c.oid)
            AND NOT EXISTS (SELECT 1 FROM gc_keep k WHERE k.oid = c.oid)
          LIMIT ?`,
        cutoff,
        GC_SWEEP_BATCH,
      )
      .toArray();
    if (victims.length === 0) return "done" as const;
    const own = `${options.repoId}/`;
    for (const victim of victims) {
      raw.exec(`DELETE FROM objects WHERE oid = ?`, victim.oid);
      raw.exec(`DELETE FROM gc_candidates WHERE oid = ?`, victim.oid);
      if (victim.type === COMMIT) {
        raw.exec(`DELETE FROM commits WHERE oid = ?`, victim.oid);
        raw.exec(`DELETE FROM commit_parents WHERE oid = ?`, victim.oid);
      }
      state.stats.deletedObjects += 1;
      state.stats.deletedBytes += victim.zsize;
      if (victim.location === "row") {
        state.stats.deletedRowBytes += victim.zsize;
      } else if (victim.location === "r2" && victim.r2_key !== null) {
        // Only this repository's own keys: a fork's row may point into its
        // parent's prefix, and the parent owns those bytes.
        if (victim.r2_key.startsWith(own)) {
          pending.push({
            key: victim.r2_key,
            after: now + GC_DELETE_DELAY_MS,
            size: victim.zsize,
            ref: { kind: "object", oid: victim.oid },
          });
          state.stats.r2BytesFreed += victim.zsize;
        }
      } else if (victim.location === "pack" && victim.pack_id !== null && victim.r2_key === null) {
        dirtyPacks.add(victim.pack_id);
      }
    }
    options.onDeleted?.();
    return "more" as const;
  });

interface PackRow extends Record<string, string | number | null> {
  readonly oid: string;
  readonly type: number;
  readonly size: number;
  readonly zsize: number;
  readonly pack_offset: number;
}

/**
 * Rewrites one pack with only the entries rows still point at, streaming
 * from ranged reads of the old pack ({@link GC_REWRITE_WINDOW} at a time)
 * into the new one, then repoints the rows. Returns the bytes freed, or
 * `undefined` when the pack was left alone.
 */
const rewritePack = (
  options: GcJobOptions,
  packId: string,
  pending: Array<PendingDelete>,
): Effect.Effect<number | undefined, StoreError> =>
  Effect.gen(function* () {
    const { sql, blobs, repoId } = options;
    const oldKey = packKeyOf(repoId, packId);
    const meta = yield* runR2(`gc head ${oldKey}`)(blobs.head(oldKey));
    if (meta === null) return undefined; // a fork's copied row, or already gone
    const totals = yield* sql.first<{ n: number; z: number; staged: number }>(
      `SELECT COUNT(*) AS n, COALESCE(SUM(zsize), 0) AS z,
              COALESCE(SUM(CASE WHEN ${LIVE_OBJECTS} THEN 0 ELSE 1 END), 0) AS staged
         FROM objects WHERE location = 'pack' AND pack_id = ? AND r2_key IS NULL`,
      packId,
    );
    // A pack an in-flight push is still staging into stays as it is.
    if (totals === undefined || totals.staged > 0) return undefined;
    const now = options.now();
    if (totals.n === 0) {
      pending.push({
        key: oldKey,
        after: now + GC_DELETE_DELAY_MS,
        size: meta.size,
        ref: { kind: "pack", packId },
      });
      return meta.size;
    }
    // The new pack's length and id, from the rows alone (pages, bounded heap).
    let length = 12 + 20;
    const id = makeSha1();
    id.update(new TextEncoder().encode(`gc\0${packId}\0`));
    let after = -1;
    for (;;) {
      const page = yield* sql.all<PackRow>(
        `SELECT oid, type, size, zsize, pack_offset FROM objects
          WHERE location = 'pack' AND pack_id = ? AND r2_key IS NULL AND pack_offset > ?
          ORDER BY pack_offset LIMIT ?`,
        packId,
        after,
        GC_REWRITE_PAGE,
      );
      if (page.length === 0) break;
      for (const row of page) {
        length += encodeTypeSize(row.type as PackEntryType, row.size).length + row.zsize;
        id.update(new TextEncoder().encode(row.oid));
      }
      after = page[page.length - 1]!.pack_offset;
    }
    const dead = meta.size - length;
    const minDead = options.repackMinDeadBytes ?? GC_REPACK_MIN_DEAD_BYTES;
    if (dead <= 0 || dead < minDead || dead < meta.size * GC_REPACK_MIN_DEAD_FRACTION) {
      return undefined;
    }
    const newId = bytesToHex(id.digest());
    const newKey = packKey(repoId, newId);

    // Stream: header, then each live entry (fresh typeSize header + its
    // compressed span, read by coalesced ranged GETs), then the trailer.
    const hash = makeSha1();
    const header = new Uint8Array(12);
    header.set([0x50, 0x41, 0x43, 0x4b], 0);
    new DataView(header.buffer).setUint32(4, 2);
    new DataView(header.buffer).setUint32(8, totals.n);
    let written = 0;
    const emit = (bytes: Uint8Array): Uint8Array => {
      hash.update(bytes);
      written += bytes.length;
      return bytes;
    };
    /** One window's entries, and the offset to continue after (none at the end). */
    const nextWindow = (
      after: number,
    ): Effect.Effect<readonly [Array<Uint8Array>, Option.Option<number>], StoreError> =>
      Effect.gen(function* () {
        const rows = yield* sql.all<PackRow>(
          `SELECT oid, type, size, zsize, pack_offset FROM objects
          WHERE location = 'pack' AND pack_id = ? AND r2_key IS NULL AND pack_offset > ?
          ORDER BY pack_offset LIMIT ?`,
          packId,
          after,
          GC_REWRITE_PAGE,
        );
        if (rows.length === 0) return [[], Option.none()] as const;
        // Rows of one window: contiguous enough to read in one GET.
        const start = rows[0]!.pack_offset;
        let take = 0;
        while (
          take < rows.length &&
          (take === 0 || rows[take]!.pack_offset + rows[take]!.zsize - start <= GC_REWRITE_WINDOW)
        )
          take++;
        const inWindow = rows.slice(0, take);
        const last = inWindow[inWindow.length - 1]!;
        const end = last.pack_offset + last.zsize;
        const body = yield* runR2(`gc read ${oldKey}`)(
          blobs.get(oldKey, { offset: start, length: end - start }),
        );
        if (body === null) {
          return yield* StoreError.make({ reason: `gc: pack ${oldKey} vanished mid-rewrite` });
        }
        const bytes = yield* body.bytes.pipe(
          Effect.mapError((error) =>
            StoreError.make({ reason: `gc read ${oldKey}: ${error.reason}` }),
          ),
        );
        if (bytes.length < end - start) {
          return yield* StoreError.make({ reason: `gc: short read of ${oldKey}` });
        }
        const out: Array<Uint8Array> = [];
        for (const row of inWindow) {
          const head = encodeTypeSize(row.type as PackEntryType, row.size);
          out.push(emit(head));
          out.push(
            emit(bytes.subarray(row.pack_offset - start, row.pack_offset - start + row.zsize)),
          );
        }
        return [out, Option.some(last.pack_offset)] as const;
      });
    const body: Stream.Stream<Uint8Array, BlobStoreError> = Stream.succeed(emit(header)).pipe(
      Stream.concat(
        Stream.paginate(-1, (after: number) =>
          nextWindow(after).pipe(
            Effect.mapError((error) => new BlobStoreErrorClass({ reason: error.reason })),
          ),
        ),
      ),
      Stream.concat(Stream.suspend(() => Stream.succeed(hash.digest()))),
    );
    yield* runR2(`gc put ${newKey}`)(blobs.put(newKey, body, { contentLength: length }));
    if (written + 20 !== length) {
      return yield* StoreError.make({
        reason: `gc: rewrote ${oldKey} as ${written + 20} bytes, expected ${length}`,
      });
    }
    // Repoint the rows, a page per transaction (both packs exist meanwhile).
    // Each row's new offset follows from the rows before it, so no list of
    // placements is held: the pages are read again in the order written,
    // after checking that they are still exactly the rows written.
    const check = makeSha1();
    check.update(new TextEncoder().encode(`gc\0${packId}\0`));
    let seen = -1;
    for (;;) {
      const page = yield* sql.all<{ oid: string; pack_offset: number }>(
        `SELECT oid, pack_offset FROM objects
          WHERE location = 'pack' AND pack_id = ? AND r2_key IS NULL AND pack_offset > ?
          ORDER BY pack_offset LIMIT ?`,
        packId,
        seen,
        GC_REWRITE_PAGE,
      );
      if (page.length === 0) break;
      for (const row of page) check.update(new TextEncoder().encode(row.oid));
      seen = page[page.length - 1]!.pack_offset;
    }
    if (bytesToHex(check.digest()) !== newId) {
      return yield* StoreError.make({
        reason: `gc: the rows of ${oldKey} changed while it was rewritten`,
      });
    }
    let offset = 12;
    let moved = -1;
    for (;;) {
      const page = yield* sql.all<PackRow>(
        `SELECT oid, type, size, zsize, pack_offset FROM objects
          WHERE location = 'pack' AND pack_id = ? AND r2_key IS NULL AND pack_offset > ?
          ORDER BY pack_offset LIMIT ?`,
        packId,
        moved,
        GC_REWRITE_PAGE,
      );
      if (page.length === 0) break;
      yield* sql.transactionSync((raw) => {
        for (const row of page) {
          offset += encodeTypeSize(row.type as PackEntryType, row.size).length;
          raw.exec(
            `UPDATE objects SET pack_id = ?, pack_offset = ? WHERE oid = ? AND pack_id = ? AND location = 'pack'`,
            newId,
            offset,
            row.oid,
            packId,
          );
          offset += row.zsize;
        }
      });
      moved = page[page.length - 1]!.pack_offset;
      yield* yieldToRequests;
    }
    pending.push({
      key: oldKey,
      after: options.now() + GC_DELETE_DELAY_MS,
      size: meta.size,
      ref: { kind: "pack", packId },
    });
    return meta.size - length;
  });

/** Every pack this repository's rows point at (its own, not a parent's). */
const ownPacks = (options: GcJobOptions): Effect.Effect<Array<string>, StoreError> =>
  options.sql
    .all<{ pack_id: string }>(
      `SELECT DISTINCT pack_id FROM objects WHERE location = 'pack' AND pack_id IS NOT NULL AND r2_key IS NULL`,
    )
    .pipe(Effect.map((rows) => rows.map((row) => row.pack_id)));

/** Queues the repository's R2 blobs no row references (crashes, aborted pushes). */
const reconcile = (
  options: GcJobOptions,
  state: GcRunState,
  pending: Array<PendingDelete>,
): Effect.Effect<void, StoreError> =>
  Effect.gen(function* () {
    const { sql, blobs, repoId } = options;
    const now = options.now();
    const queued = new Set(pending.map((entry) => entry.key));
    const packIds = new Set(
      (yield* sql.all<{ pack_id: string }>(
        `SELECT DISTINCT pack_id FROM objects WHERE pack_id IS NOT NULL`,
      )).map((row) => row.pack_id),
    );
    const listed = (prefix: string) =>
      blobs.list(prefix).pipe(
        Stream.runCollect,
        runR2(`gc list ${prefix}`),
        Effect.map((chunk) => Array.from(chunk)),
      );
    const old = (uploaded: number | undefined) =>
      uploaded !== undefined && now - uploaded >= GC_RECONCILE_MIN_AGE_MS;
    for (const blob of yield* listed(packsPrefix(repoId))) {
      const match = /\/packs\/pack-([0-9a-f]+)\.pack$/.exec(blob.key);
      if (match === null || packIds.has(match[1]!) || queued.has(blob.key) || !old(blob.uploaded))
        continue;
      pending.push({
        key: blob.key,
        after: now,
        size: blob.size,
        ref: { kind: "pack", packId: match[1]! },
      });
      state.stats.orphanBlobs += 1;
      state.stats.r2BytesFreed += blob.size;
    }
    for (const blob of yield* listed(incomingPrefix(repoId))) {
      const match = /\/incoming\/([^/]+)\.pack$/.exec(blob.key);
      if (match === null) continue;
      const packId = `${WIRE_PACK_PREFIX}${match[1]!}`;
      if (packIds.has(packId) || queued.has(blob.key) || !old(blob.uploaded)) continue;
      pending.push({ key: blob.key, after: now, size: blob.size, ref: { kind: "pack", packId } });
      state.stats.orphanBlobs += 1;
      state.stats.r2BytesFreed += blob.size;
    }
    const objects = (yield* listed(objectsPrefix(repoId))).filter(
      (blob) => !queued.has(blob.key) && old(blob.uploaded),
    );
    for (let at = 0; at < objects.length; at += 100) {
      const slice = objects.slice(at, at + 100).flatMap((blob) => {
        const oid = oidOfObjectKey(blob.key);
        return oid === undefined ? [] : [{ blob, oid }];
      });
      if (slice.length === 0) continue;
      // A key is used when a row names it (each write of an object has a
      // key of its own, so another copy's row does not keep it).
      const used = new Set(
        (yield* sql.all<{ r2_key: string | null }>(
          `SELECT r2_key FROM objects WHERE oid IN (${slice.map(() => "?").join(", ")})`,
          ...slice.map((entry) => entry.oid),
        )).map((row) => row.r2_key),
      );
      slice.forEach(({ blob, oid }) => {
        if (used.has(blob.key)) return;
        pending.push({ key: blob.key, after: now, size: blob.size, ref: { kind: "object", oid } });
        state.stats.orphanBlobs += 1;
        state.stats.r2BytesFreed += blob.size;
      });
    }
  });

/**
 * Deletes the queued R2 keys that are due, unless the repository has forks
 * (they may read them) or a row references them again. Returns what is
 * still queued.
 */
export const flushPendingDeletes = (
  options: Pick<GcJobOptions, "sql" | "blobs" | "forkCount" | "now">,
  pending: ReadonlyArray<PendingDelete>,
): Effect.Effect<
  { readonly kept: Array<PendingDelete>; readonly deleted: number; readonly bytes: number },
  StoreError
> =>
  Effect.gen(function* () {
    const now = options.now();
    const due = pending.filter((entry) => entry.after <= now);
    const kept = pending.filter((entry) => entry.after > now);
    if (due.length === 0) return { kept, deleted: 0, bytes: 0 };
    if ((yield* options.forkCount) > 0) return { kept: [...pending], deleted: 0, bytes: 0 };
    const packIds = due.flatMap((entry) => (entry.ref.kind === "pack" ? [entry.ref.packId] : []));
    const oids = due.flatMap((entry) => (entry.ref.kind === "object" ? [entry.ref.oid] : []));
    // The row check is one synchronous step. Pack keys are written only by
    // this repository's alarm jobs, which never run during a flush.
    const deletable = yield* options.sql.transactionSync((raw) => {
      const stillPacks = new Set<string>();
      for (let at = 0; at < packIds.length; at += 100) {
        const part = packIds.slice(at, at + 100);
        for (const row of raw
          .exec<{ pack_id: string }>(
            `SELECT DISTINCT pack_id FROM objects WHERE pack_id IN (${part.map(() => "?").join(", ")})`,
            ...part,
          )
          .toArray())
          stillPacks.add(row.pack_id);
      }
      // An object's key is kept while a row names it. Every write has a key
      // of its own (Keys.ts `objectWriteKey`), so no later write can reuse a
      // key queued here; a row of the older oid-only form still names it.
      const stillKeys = new Set<string>();
      for (let at = 0; at < oids.length; at += 100) {
        const part = oids.slice(at, at + 100);
        for (const row of raw
          .exec<{ r2_key: string | null }>(
            `SELECT r2_key FROM objects WHERE oid IN (${part.map(() => "?").join(", ")})`,
            ...part,
          )
          .toArray())
          if (row.r2_key !== null) stillKeys.add(row.r2_key);
      }
      return due.filter((entry) =>
        entry.ref.kind === "pack"
          ? !stillPacks.has(entry.ref.packId)
          : entry.ref.kind === "object"
            ? !stillKeys.has(entry.key)
            : true,
      );
    });
    for (let at = 0; at < deletable.length; at += 1000) {
      yield* runR2("gc delete")(
        options.blobs.delete(deletable.slice(at, at + 1000).map((entry) => entry.key)),
      );
    }
    return {
      kept,
      deleted: deletable.length,
      bytes: deletable.reduce((sum, entry) => sum + entry.size, 0),
    };
  });

/**
 * Queue entries for pack keys another job unreferenced (a geometric
 * merge's inputs): deleted by {@link flushPendingDeletes} like GC's own, so
 * only once no row names the pack and the repository has no forks (a
 * fork's rows name its parent's packs by key).
 */
export const pendingPackDeletes = (
  repoId: string,
  keys: ReadonlyArray<{ readonly key: string; readonly size: number }>,
  after: number,
): Array<PendingDelete> =>
  keys.map(({ key, size }) => {
    const packId = packIdOfKey(repoId, key);
    return {
      key,
      after,
      size,
      ref: packId === undefined ? { kind: "orphan" as const } : { kind: "pack" as const, packId },
    };
  });

/** What {@link stepGc} reports back. */
export type GcStepOutcome =
  | { readonly _tag: "continue"; readonly delayMs: number }
  | { readonly _tag: "finished" };

/**
 * Advances a run until `deadline` (epoch ms) or its end. Mutates `state`
 * and `pending`; the caller persists both after every call (and may call
 * again immediately, or re-arm the alarm `delayMs` later).
 */
export const stepGc = (
  options: GcJobOptions,
  state: GcRunState,
  pending: Array<PendingDelete>,
  deadline: number,
): Effect.Effect<GcStepOutcome, StoreError> =>
  Effect.gen(function* () {
    const dirty = new Set(state.packs ?? []);
    const save = () => {
      state.packs = Array.from(dirty);
    };
    // Also bounded by batches: workerd advances its clock only on I/O.
    for (let batch = 0; batch < GC_SLICE_BATCHES && options.now() < deadline; batch++) {
      const phase = state.phase;
      switch (state.phase) {
        case "mark": {
          const more = yield* markBatch(options, state);
          if (!more) {
            state.phase = state.resumeSweep === true ? "sweep" : "candidates";
            state.resumeSweep = undefined;
          }
          break;
        }
        case "candidates": {
          const more = yield* candidateBatch(options, state);
          if (!more) {
            state.candidatesAt = options.now();
            state.cursor = undefined;
            // Recent unreachable objects keep everything they reach (git's
            // "recent objects" rule): a candidate taken off the list by a
            // push, or one a REST write made reachable between runs, gets a
            // new first-seen time while what it points at keeps an older
            // one, and must not lose its closure before it is due itself.
            const candidatesAt = state.candidatesAt;
            yield* options.sql.transactionSync((raw) => {
              // A push still staging may have deduplicated against an
              // object before it (again) became a candidate, with no later
              // freshening to take it off the list: what was first seen
              // since the oldest such push started is not due, and keeps
              // its closure like any recent candidate. (A sweep-time bound
              // kept such an object but not what it reaches, which a later
              // push or ref write could then rely on.) A push staging for
              // longer than the staging TTL has crashed.
              const staging = raw
                .exec<{ at: number | null }>(
                  `SELECT MIN(started_at) AS at FROM pushes WHERE state = 'staging' AND started_at > ?`,
                  candidatesAt - GC_STAGING_TTL_MS,
                )
                .toArray()[0]?.at;
              const cutoff = Math.min(
                candidatesAt - state.graceMs,
                staging == null ? Infinity : staging - 1,
              );
              state.cutoff = cutoff;
              raw.exec(
                `INSERT OR IGNORE INTO gc_queue (oid)
                   SELECT oid FROM gc_candidates WHERE first_seen > ?`,
                cutoff,
              );
            });
            state.phase = "protect";
          }
          break;
        }
        case "protect": {
          const more = yield* markBatch(options, state);
          if (!more) state.phase = "barrier";
          break;
        }
        case "barrier": {
          const oldest = yield* options.stagingSince();
          if (oldest !== undefined && oldest <= (state.candidatesAt ?? 0)) {
            save();
            return { _tag: "continue", delayMs: 1_000 } as const;
          }
          state.phase = "sweep";
          break;
        }
        case "sweep": {
          const outcome = yield* sweepBatch(options, state, pending, dirty);
          if (outcome === "mark") {
            state.phase = "mark";
            state.resumeSweep = true;
          } else if (outcome === "done") {
            // Every pack is a repack candidate: wire packs carry the push's
            // trees and deltas, which no row points at.
            for (const id of yield* ownPacks(options)) dirty.add(id);
            state.phase = "repack";
          }
          break;
        }
        case "repack": {
          const next = Array.from(dirty).sort()[0];
          if (next === undefined) {
            state.phase = "reconcile";
            break;
          }
          const freed = yield* rewritePack(options, next, pending);
          dirty.delete(next);
          if (freed !== undefined) {
            state.stats.packsRewritten += 1;
            state.stats.r2BytesFreed += freed;
          }
          break;
        }
        case "reconcile": {
          // Keys under the prefix may be read by forks through their copied
          // rows: only reconcile a repository without forks.
          if ((yield* options.forkCount) === 0) yield* reconcile(options, state, pending);
          state.stats.deferred = yield* options.sql.transactionSync((raw) => {
            // Candidates a catch-up found reachable again are not candidates.
            raw.exec(
              `DELETE FROM gc_candidates WHERE EXISTS (SELECT 1 FROM gc_mark m WHERE m.oid = gc_candidates.oid)`,
            );
            raw.exec(`DELETE FROM gc_mark`);
            raw.exec(`DELETE FROM gc_keep`);
            raw.exec(`DELETE FROM gc_queue`);
            raw.exec(`DELETE FROM config WHERE key = ?`, GC_SWEEP_CUTOFF_KEY);
            return (
              raw.exec<{ n: number }>(`SELECT COUNT(*) AS n FROM gc_candidates`).toArray()[0]?.n ??
              0
            );
          });
          state.stats.databaseBytesAfter = options.databaseSize();
          save();
          return { _tag: "finished" } as const;
        }
      }
      if (state.phase !== phase) {
        save();
        yield* options.sql.run(
          `INSERT OR REPLACE INTO config (key, value) VALUES ('gc_state', ?)`,
          JSON.stringify(state),
        );
      }
      yield* yieldToRequests;
    }
    save();
    return { _tag: "continue", delayMs: 500 } as const;
  });

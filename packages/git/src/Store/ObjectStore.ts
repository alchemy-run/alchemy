/**
 * The concrete object store: DO SQLite rows + R2 overflow (DESIGN.md §3.3).
 *
 * Implements the git layer's `ObjectSource` contract over the `objects`
 * table, dispatching byte reads on the `location` column:
 *
 * - `'row'`  — the `zdata` BLOB (zlib(content), no loose header),
 * - `'r2'`   — a streamed R2 `get` of `r2_key` (which may point into a fork
 *   parent's prefix — immutable, shared),
 * - `'pack'` — v1.1 compaction; reads die with {@link NotImplementedError}
 *   until the compaction alarm lands (schema-ready, DESIGN.md §10).
 *
 * Plus the push-side surface the protocol layer needs: staged inserts with
 * the row/R2 placement policy, batched metadata reads, and the
 * staged-∪-live membership oracle behind the receive-pack connectivity
 * check (DESIGN.md §3.6 step 5).
 *
 * All reads on the `ObjectSource` surface see **live objects only**
 * (`staged_push IS NULL`); staged rows become visible to fetches only after
 * the final `transactionSync` flips them live.
 */
import type * as cf from "@cloudflare/workers-types";
import { RuntimeContext } from "alchemy/RuntimeContext";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import type { BlobStoreError, BlobStoreShape } from "../BlobStore.ts";
import type { ObjectType, Oid } from "../Protocol/ObjectCodec.ts";
import { concatBytes, encodeTypeSize, type PackEntryType } from "../Protocol/ObjectCodec.ts";
import type { ManifestEntry } from "../Protocol/Store.ts";
import {
  StoreError,
  type ObjectLocation,
  type ObjectMeta,
  type ObjectSource,
} from "../Protocol/Store.ts";
import * as Zlib from "../Protocol/Zlib.ts";
import { objectWriteKey, packKeyOfRow } from "./Keys.ts";
import type { ObjectMetaRow, SqlClient } from "./Sql.ts";

// ─────────────────────────────────────────────────────────────────────────────
// Constants & errors
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Compressed-size threshold above which an object's bytes are offloaded to
 * R2 (`location = 'r2'`) instead of a row BLOB — 1 MiB, a safety margin
 * under the 2 MB SQLite row cap (DESIGN.md §3.3).
 */
export const R2_OFFLOAD_THRESHOLD = 1_048_576;

/**
 * Per-object uncompressed size cap for v1 — 64 MiB. Delta application needs
 * base + result in memory; this keeps worst-case ingest memory bounded.
 * Enforced by `PackParser` (rejected with `unpack object too large`);
 * exported here as the storage layer's authoritative constant.
 */
export const MAX_OBJECT_SIZE = 67_108_864;

/**
 * Window size for coalesced reads out of compacted packs (DESIGN §15
 * bottleneck 2). Touching one object in a window fetches the whole window,
 * so a fetch that walks thousands of objects costs a handful of R2 GETs
 * instead of thousands.
 */
export const WINDOW_BYTES = 4 * 1024 * 1024;

/**
 * Objects per batch on the emission/closure paths — one SQL statement and
 * one emitted chunk per batch instead of per object (DESIGN §22).
 */
export const EMIT_BATCH = 256;

/**
 * Rows per multi-row `INSERT` while staging a push: 6 bindings per row, and
 * Durable Object SQLite allows at most 100 bound parameters per statement
 * (`MAX_IN_PARAMS`) — 16 rows is 96. Still a 16x cut in statement
 * executions over one row per statement (see `insertStagedBatch`).
 */
export const STAGE_INSERT_ROWS = 16;

const chunkArray = <T>(items: ReadonlyArray<T>, size: number): Array<Array<T>> => {
  const out: Array<Array<T>> = [];
  for (let i = 0; i < items.length; i += size) {
    out.push(items.slice(i, i + size) as Array<T>);
  }
  return out;
};

/**
 * Isolate-wide budget for retained pack windows — 32 MiB (8 windows).
 *
 * The cache is a module-level LRU shared by every repo instance in the
 * isolate, not a per-instance map: Durable Object instances of one class
 * share an isolate and its 128 MiB, so per-instance caches multiply with
 * the number of active repos. Measured (DESIGN §22.4): a 36 MiB push into a
 * second repo was rejected with "isolate exceeded its memory limit" while
 * the first repo's caches were resident. Keys carry the repo id
 * (`packKey`), so sharing is safe.
 */
export const WINDOW_CACHE_BYTES = 32 * 1024 * 1024;

/**
 * Windows fetched ahead of the one being emitted (DESIGN §22.4). Blob
 * storage GETs cost ~150–250 ms each regardless of size, and a 40 MiB
 * pack is ten of them; fetched one at a time they were half of the
 * dynamic transfer time. 3 ahead + 1 current stays within the cache.
 */
export const PACK_LOOKAHEAD = 3;

const windows = new Map<string, { start: number; bytes: Uint8Array }>();
let windowBytes = 0;
const retainWindow = (cacheKey: string, slab: { start: number; bytes: Uint8Array }) => {
  windows.set(cacheKey, slab);
  windowBytes += slab.bytes.byteLength;
  while (windowBytes > WINDOW_CACHE_BYTES && windows.size > 1) {
    const oldest = windows.keys().next().value;
    if (oldest === undefined) break;
    windowBytes -= windows.get(oldest)!.bytes.byteLength;
    windows.delete(oldest);
  }
};

/**
 * Raised (as a defect, via `Effect.die`) when a v1 code path reaches a
 * feature the design explicitly defers — currently only reads of
 * `location = 'pack'` objects, which exist starting with v1.1 compaction.
 */
export class NotImplementedError extends Schema.TaggedError<NotImplementedError>()(
  "NotImplementedError",
  { feature: Schema.String },
) {}

// ─────────────────────────────────────────────────────────────────────────────
// Contract
// ─────────────────────────────────────────────────────────────────────────────

/**
 * A pack entry resolved by `PackParser`, ready to stage: the object id, its
 * numeric type, uncompressed size, and the zlib-compressed bytes to store
 * (the pack's compressed span verbatim for non-delta entries; a fresh
 * `deflate(content)` for delta-resolved ones).
 */
/**
 * The live-object predicate (DESIGN §22.14). A push's rows are live the
 * moment its `pushes` row is committed; the per-row `staged_push` column
 * is nulled afterwards, off the response path (`flipPush`), and by GC as a
 * safety net. Reads never wait for that rewrite.
 */
export const LIVE_OBJECTS =
  "(staged_push IS NULL OR staged_push IN (SELECT push_id FROM pushes WHERE state = 'committed'))";

/**
 * Drops `oids` from GC's candidate list ("freshening", Jobs/Gc.ts). Called
 * inside the transaction that relies on the objects — staging a push batch
 * that deduplicates against them, the connectivity check — so a sweep
 * batch either ran first (the object is gone, and the caller inserts it
 * again or reports it missing) or will not delete it this run. One indexed
 * probe when no run has candidates.
 */
export const freshenSync = (raw: cf.SqlStorage, oids: ReadonlyArray<string>): void => {
  if (oids.length === 0) return;
  if (raw.exec(`SELECT 1 FROM gc_candidates LIMIT 1`).toArray().length === 0) return;
  for (let at = 0; at < oids.length; at += 100) {
    const part = oids.slice(at, at + 100);
    const list = part.map(() => "?").join(", ");
    // Its closure is kept too: a run in progress marks it before it
    // deletes anything else (a run that starts later clears the queue and
    // keeps the closure of every recent candidate).
    raw.exec(
      `INSERT OR IGNORE INTO gc_queue (oid) SELECT oid FROM gc_candidates WHERE oid IN (${list})`,
      ...part,
    );
    raw.exec(`DELETE FROM gc_candidates WHERE oid IN (${list})`, ...part);
  }
};

/**
 * Rows visible to push `?` (bind the push id twice): live rows, its own
 * staged rows, and staged rows another push owns that it staged too.
 */
export const STAGED_BY =
  "(staged_push = ? OR EXISTS (SELECT 1 FROM staged_owners so WHERE so.oid = objects.oid AND so.push_id = ?))";

/**
 * Records `pushId` as a second owner of the rows among `oids` that another
 * push staged and has not committed. Called in the transaction whose
 * `INSERT OR IGNORE` found them, so the other push cannot abort in between.
 * Taking the row over instead (as alchemy did, to adopt a crashed push's
 * rows) lost it when the other push committed and this one then aborted.
 */
export const shareStagedSync = (
  raw: cf.SqlStorage,
  oids: ReadonlyArray<string>,
  pushId: string,
): void => {
  for (let at = 0; at < oids.length; at += 97) {
    const part = oids.slice(at, at + 97);
    raw.exec(
      `INSERT OR IGNORE INTO staged_owners (push_id, oid)
         SELECT ?, oid FROM objects
          WHERE oid IN (${part.map(() => "?").join(", ")})
            AND staged_push IS NOT NULL AND staged_push != ?
            AND staged_push NOT IN (SELECT push_id FROM pushes WHERE state = 'committed')`,
      pushId,
      ...part,
      pushId,
    );
  }
};

/**
 * Inside the ref transaction that commits `pushId`: the rows it shares with
 * a push still staging become its own, so they go live with it.
 */
export const commitStagedSync = (raw: cf.SqlStorage, pushId: string): void => {
  raw.exec(
    `UPDATE objects SET staged_push = ?
      WHERE oid IN (SELECT oid FROM staged_owners WHERE push_id = ?)
        AND staged_push IS NOT NULL AND staged_push != ?
        AND staged_push NOT IN (SELECT push_id FROM pushes WHERE state = 'committed')`,
    pushId,
    pushId,
    pushId,
  );
  raw.exec(`DELETE FROM staged_owners WHERE push_id = ?`, pushId);
};

/**
 * Drops an aborted (or crashed) push's staged rows: a row another push
 * also staged passes to that push; the rest are deleted (a commit a push
 * adopted from a GC sweep, see {@link freshenStagedSync}, with its graph
 * rows). The caller deletes the `pushes` row.
 */
export const releaseStagedSync = (raw: cf.SqlStorage, pushId: string): void => {
  raw.exec(
    `UPDATE objects SET staged_push =
       (SELECT so.push_id FROM staged_owners so WHERE so.oid = objects.oid AND so.push_id != ? ORDER BY so.push_id LIMIT 1)
      WHERE staged_push = ?
        AND EXISTS (SELECT 1 FROM staged_owners so WHERE so.oid = objects.oid AND so.push_id != ?)`,
    pushId,
    pushId,
    pushId,
  );
  // A push that now owns a row outright no longer shares it.
  raw.exec(
    `DELETE FROM staged_owners
      WHERE EXISTS (SELECT 1 FROM objects o WHERE o.oid = staged_owners.oid AND o.staged_push = staged_owners.push_id)`,
  );
  raw.exec(`DELETE FROM staged_owners WHERE push_id = ?`, pushId);
  for (const table of ["commit_parents", "commits"])
    raw.exec(
      `DELETE FROM ${table} WHERE oid IN (SELECT oid FROM objects WHERE staged_push = ? AND type = 1)`,
      pushId,
    );
  raw.exec(`DELETE FROM objects WHERE staged_push = ?`, pushId);
};

/**
 * Freshens the objects a push's staged batch duplicates ({@link freshenSync}),
 * except those a GC sweep in progress may have partly deleted
 * ({@link doomedSync}): marking one would keep it, and a later push or ref
 * write could rely on it, without what the sweep already took from under
 * it. The push adopts those rows instead (as it adopts a crashed push's),
 * which takes them out of the sweep: they become live again only if the
 * push commits, after its connectivity check has checked everything they
 * point at, and go with the push if it aborts.
 */
export const freshenStagedSync = (
  raw: cf.SqlStorage,
  oids: ReadonlyArray<string>,
  pushId: string,
): void => {
  const doomed = doomedSync(raw, oids);
  if (doomed.size > 0) {
    const adopted = Array.from(doomed);
    for (let at = 0; at < adopted.length; at += 99) {
      const part = adopted.slice(at, at + 99);
      const list = part.map(() => "?").join(", ");
      raw.exec(`UPDATE objects SET staged_push = ? WHERE oid IN (${list})`, pushId, ...part);
      raw.exec(`DELETE FROM gc_candidates WHERE oid IN (${list})`, ...part);
    }
  }
  freshenSync(raw, doomed.size === 0 ? oids : oids.filter((oid) => !doomed.has(oid)));
};

/**
 * Oids of `oids` that a GC sweep in progress may have partly deleted: due
 * candidates (first seen unreachable at or before the sweep's cutoff) that
 * nothing marked or kept. Some of what they reach may be gone already, so
 * a caller that would make one reachable without its closure (a ref write,
 * a push's connectivity check) treats it as missing. Empty when no sweep
 * is running.
 */
export const doomedSync = (raw: cf.SqlStorage, oids: ReadonlyArray<string>): Set<string> => {
  const doomed = new Set<string>();
  if (oids.length === 0) return doomed;
  const cutoff = raw
    .exec<{ value: string }>(`SELECT value FROM config WHERE key = 'gc_sweep_cutoff'`)
    .toArray()[0]?.value;
  if (cutoff === undefined) return doomed;
  for (let at = 0; at < oids.length; at += 99) {
    const part = oids.slice(at, at + 99);
    for (const row of raw
      .exec<{ oid: string }>(
        `SELECT c.oid FROM gc_candidates c
          WHERE c.oid IN (${part.map(() => "?").join(", ")}) AND c.first_seen <= ?
            AND NOT EXISTS (SELECT 1 FROM gc_mark m WHERE m.oid = c.oid)
            AND NOT EXISTS (SELECT 1 FROM gc_keep k WHERE k.oid = c.oid)`,
        ...part,
        Number(cutoff),
      )
      .toArray())
      doomed.add(row.oid);
  }
  return doomed;
};

export interface StagedObject {
  readonly oid: Oid;
  /**
   * Set when the bytes already live in a pack in blob storage (a promoted
   * wire pack, DESIGN §22.5): the row is staged as `location='pack'` with
   * these coordinates and `zdata` is NOT stored.
   */
  readonly pack?: { readonly packId: string; readonly offset: number } | undefined;
  /**
   * Compressed span when `zdata` is not carried (a promoted row whose
   * bytes live in the pack): the insert must record the real size.
   */
  readonly zsize?: number | undefined;
  readonly type: ObjectType;
  /** Uncompressed content size in bytes. */
  readonly size: number;
  /** `zlib(content)` without the loose header. */
  readonly zdata: Uint8Array;
}

/** Outcome of {@link ObjectStore.insertStaged}. */
export type InsertOutcome = "inserted" | "exists";

/**
 * The full storage surface of a repo's objects: the read-only
 * `ObjectSource` the protocol layer consumes, plus batched metadata reads,
 * staged inserts, and the connectivity-check membership oracle.
 */
export interface ObjectStore extends ObjectSource {
  /**
   * Inflated content for many objects, one statement per ~256 oids — the
   * closure walk reads whole tree levels this way instead of one SQL
   * round trip per tree (DESIGN §22). Missing oids are simply absent.
   */
  readonly readContentBatch: (
    oids: ReadonlyArray<Oid>,
  ) => Effect.Effect<ReadonlyMap<Oid, Uint8Array>, StoreError>;
  readonly packEntries: (
    entries: ReadonlyArray<ManifestEntry>,
  ) => Stream.Stream<Uint8Array, StoreError>;
  /**
   * Batched metadata for many oids (live objects only). Chunked `IN`
   * queries, ≤ 100 params each. Missing oids are simply absent from the map.
   */
  readonly getMetaBatch: (
    oids: ReadonlyArray<Oid>,
  ) => Effect.Effect<ReadonlyMap<Oid, ObjectMeta>, StoreError>;
  /**
   * Stages one resolved object for `pushId` (DESIGN.md §3.6 step 4).
   *
   * Placement policy: compressed size > 1 MiB ⇒ the bytes are written to R2
   * **first** (`{repoId}/objects/{oid}.{nonce}`, a key per write), then the
   * metadata row; otherwise the row carries the BLOB.
   *
   * Existing oids are skipped (idempotent re-push). A row staged by a
   * **different** push that has not committed (a concurrent or crashed one)
   * is shared: this push owns it too ({@link shareStagedSync}), so it goes
   * live when either commits and is deleted only if both abort.
   */
  readonly insertStaged: (
    pushId: string,
    object: StagedObject,
  ) => Effect.Effect<InsertOutcome, StoreError>;
  /**
   * Batched sibling of {@link ObjectStore.insertStaged} — the ingest hot
   * path (DESIGN.md §16.6).
   *
   * Staging objects one at a time costs two statements each (an existence
   * probe and an insert), so a 13.7k-object push ran ~27k statements and
   * ~13.7k transactions inside a single-threaded Durable Object. This
   * inserts a whole batch in **one** `transactionSync` with
   * `INSERT OR IGNORE` (no probe), then adopts any rows left staged by a
   * crashed push with one chunked `UPDATE`.
   *
   * Oversize objects (> 1 MiB compressed) still go through the per-object
   * path, since each needs its own R2 write first.
   */
  readonly insertStagedBatch: (
    pushId: string,
    objects: ReadonlyArray<StagedObject>,
  ) => Effect.Effect<void, StoreError>;
  /** A live object's type and content for thin-delta resolution, or `undefined`. */
  /** Read only live objects or objects staged by this push, with a caller-selected size cap. */
  readonly readPrepared: (
    pushId: string,
    oid: Oid,
    maxBytes: number,
  ) => Effect.Effect<
    { readonly type: ObjectType; readonly content: Uint8Array } | undefined,
    StoreError
  >;
  readonly readBase: (
    oid: Oid,
  ) => Effect.Effect<
    { readonly type: ObjectType; readonly content: Uint8Array } | undefined,
    StoreError
  >;
  /**
   * The connectivity-check membership oracle: returns the subset of `oids`
   * that exist in **neither** the live store **nor** this push's staged
   * rows. An empty result means every referenced object is present and the
   * push is safe to commit.
   */
  readonly missingObjects: (
    oids: ReadonlyArray<Oid>,
    pushId: string,
  ) => Effect.Effect<ReadonlyArray<Oid>, StoreError>;
}

/**
 * Dependencies of {@link makeObjectStore}. Plain values (not Layers) so
 * `RepoObject.ts` wires the store inside its inner per-instance effect.
 */
export interface ObjectStoreOptions {
  /** The repo DO's SQL client (see `makeSqlClient`). */
  readonly sql: SqlClient;
  /** The swappable bulk-byte store (R2 by default — see `BlobStore.ts`). */
  readonly blobs: BlobStoreShape;
  /** The repo's ULID — the R2 key prefix (DESIGN.md §3.2). */
  readonly repoId: string;
}

// ─────────────────────────────────────────────────────────────────────────────
// Implementation
// ─────────────────────────────────────────────────────────────────────────────

const VALID_LOCATIONS: ReadonlySet<string> = new Set(["row", "r2", "pack"]);

const isObjectType = (type: number): type is ObjectType =>
  type === 1 || type === 2 || type === 3 || type === 4;

const metaFromRow = (row: ObjectMetaRow): Effect.Effect<ObjectMeta, StoreError> => {
  if (!isObjectType(row.type) || !VALID_LOCATIONS.has(row.location)) {
    return Effect.fail(
      StoreError.make({
        reason: `corrupt objects row for ${row.oid}: type=${row.type} location=${row.location}`,
      }),
    );
  }
  return Effect.succeed({
    oid: row.oid,
    type: row.type,
    size: row.size,
    zsize: row.zsize,
    location: row.location as ObjectLocation,
  });
};

/**
 * Returns a plain `ArrayBuffer` view of the bytes for SQLite BLOB binding
 * (workerd binds `ArrayBuffer`, not typed arrays). Zero-copy when the view
 * spans its whole buffer.
 */
const toArrayBuffer = (bytes: Uint8Array): ArrayBuffer =>
  bytes.byteOffset === 0 &&
  bytes.byteLength === bytes.buffer.byteLength &&
  bytes.buffer instanceof ArrayBuffer
    ? bytes.buffer
    : (bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer);

/** Row projection used by the byte-read dispatch. */
interface ZDataRow extends Record<string, string | number | ArrayBuffer | null> {
  readonly oid: string;
  readonly location: string;
  readonly zdata: ArrayBuffer | null;
  readonly r2_key: string | null;
  /** sha1 of the containing pack when `location='pack'` (DESIGN §12.1). */
  readonly pack_id: string | null;
  /** Byte offset of this object's zdata span inside that pack. */
  readonly pack_offset: number | null;
  /** Length of the zdata span (mirrors `zsize`). */
  readonly zsize: number;
}

/**
 * Creates the {@link ObjectStore} for one repo. Plain factory — no Layers —
 * so `RepoObject.ts` can wire it in its inner effect with the ambient
 * `state`/bucket handles.
 */
export const makeObjectStore = (options: ObjectStoreOptions): ObjectStore => {
  const { sql, blobs, repoId } = options;

  /** Discharges the blob store's `RuntimeContext` coloring and closes the
   * error union into `StoreError` (we run inside the Repo DO). */
  const runBlob = <A>(
    effect: Effect.Effect<A, BlobStoreError, RuntimeContext>,
    what: string,
  ): Effect.Effect<A, StoreError> =>
    effect.pipe(
      Effect.mapError((error) => StoreError.make({ reason: `${what}: ${error.reason}` })),
      Effect.provide(RuntimeContext.phantom),
    );

  const zlibToStore = (error: Zlib.ZlibError): StoreError =>
    StoreError.make({ reason: error.reason });

  const readRow = (
    oid: Oid,
    pushId: string | null = null,
  ): Effect.Effect<ZDataRow | undefined, StoreError> =>
    sql.first<ZDataRow>(
      `SELECT oid, location, zdata, r2_key, pack_id, pack_offset, zsize
         FROM objects WHERE oid = ? AND (${LIVE_OBJECTS} OR ${STAGED_BY})`,
      oid,
      pushId,
      pushId,
    );

  const requireRow = Effect.fn(function* (oid: Oid, pushId: string | null = null) {
    const row = yield* readRow(oid, pushId);
    if (row === undefined) {
      return yield* StoreError.make({ reason: `object not found: ${oid}` });
    }
    return row;
  });

  /** Fetches the R2 body for an `'r2'`-located row. */
  const r2Body = Effect.fn(function* (oid: Oid, r2Key: string | null) {
    if (r2Key === null) {
      return yield* StoreError.make({
        reason: `object ${oid} has location='r2' but no r2_key`,
      });
    }
    const body = yield* runBlob(blobs.get(r2Key), `blob get ${r2Key}`);
    if (body === null) {
      return yield* StoreError.make({ reason: `R2 object missing: ${r2Key}` });
    }
    return body;
  });

  /**
   * Coalesced window cache over compacted packs (DESIGN §15 bottleneck 2).
   *
   * A pack read is one ranged R2 GET per object if done naively — and a
   * fetch that walks a few thousand objects then costs a few thousand
   * serialized round trips. Measured: **68 s to serve a 53 KiB fetch** over
   * a 1202-object pack. Instead, reads are served out of window-aligned
   * slabs: touching any object in a window fetches the whole window once,
   * and every other object inside it is then free. A small pack collapses
   * to a single GET.
   *
   * Bounded by construction: at most {@link MAX_CACHED_WINDOWS} windows of
   * {@link WINDOW_BYTES} are retained (insertion-ordered LRU), so the cache
   * cannot outgrow the isolate's memory budget.
   */

  const readWindow = Effect.fn(function* (key: string, windowIndex: number) {
    const cacheKey = `${key}:${windowIndex}`;
    const hit = windows.get(cacheKey);
    if (hit !== undefined) {
      // Refresh recency (Map iterates in insertion order).
      windows.delete(cacheKey);
      windows.set(cacheKey, hit);
      return hit;
    }
    const start = windowIndex * WINDOW_BYTES;
    const body = yield* runBlob(
      blobs.get(key, { offset: start, length: WINDOW_BYTES }),
      `blob window get ${key}`,
    );
    if (body === null) {
      return yield* StoreError.make({ reason: `pack missing: ${key}` });
    }
    const bytes = yield* body.bytes.pipe(
      Effect.mapError((error) => StoreError.make({ reason: `R2 read ${key}: ${error.message}` })),
    );
    const slab = { start, bytes };
    retainWindow(cacheKey, slab);
    return slab;
  });

  /**
   * Reads an object's zdata span out of a compacted R2 pack (DESIGN §12.1),
   * via the window cache above.
   *
   * `pack_offset` addresses the object's **zdata** directly (not the pack
   * entry header), so the slice is exactly the stored compressed bytes —
   * the same bytes a `location='row'` object holds in its BLOB. Entry
   * headers are regenerated from `(type, size)` at emission time.
   */
  const packBytes = Effect.fn(function* (oid: Oid, row: ZDataRow) {
    if (row.pack_id === null || row.pack_offset === null) {
      return yield* StoreError.make({
        reason: `object ${oid} has location='pack' but no pack coordinates`,
      });
    }
    const key = packKeyOfRow(repoId, { pack_id: row.pack_id, r2_key: row.r2_key });
    const offset = row.pack_offset;
    const windowIndex = Math.floor(offset / WINDOW_BYTES);
    const slab = yield* readWindow(key, windowIndex);
    const relative = offset - slab.start;
    if (relative >= 0 && relative + row.zsize <= slab.bytes.length) {
      // Copy out: the slab is retained by the cache and must not be aliased.
      return slab.bytes.slice(relative, relative + row.zsize);
    }
    // The object straddles the window boundary (or the window was short) —
    // fall back to an exact ranged read for this one object.
    const body = yield* runBlob(
      blobs.get(key, { offset, length: row.zsize }),
      `blob ranged get ${key}`,
    );
    if (body === null) {
      return yield* StoreError.make({ reason: `pack missing: ${key}` });
    }
    return yield* body.bytes.pipe(
      Effect.mapError((error) => StoreError.make({ reason: `R2 read ${key}: ${error.message}` })),
    );
  });

  /** Reads the stored compressed bytes fully into memory. */
  const readZBytes = Effect.fn(function* (oid: Oid, pushId: string | null = null) {
    const row = yield* requireRow(oid, pushId);
    switch (row.location) {
      case "row": {
        if (row.zdata === null) {
          return yield* StoreError.make({
            reason: `object ${oid} has location='row' but NULL zdata`,
          });
        }
        return new Uint8Array(row.zdata);
      }
      case "r2": {
        const body = yield* r2Body(oid, row.r2_key);
        return yield* body.bytes.pipe(
          Effect.mapError((error) =>
            StoreError.make({
              reason: `R2 read ${row.r2_key}: ${error.message}`,
            }),
          ),
        );
      }
      case "pack":
        return yield* packBytes(oid, row);
      default:
        return yield* StoreError.make({
          reason: `object ${oid} has unknown location '${row.location}'`,
        });
    }
  });

  const getMetaBatch = (
    oids: ReadonlyArray<Oid>,
  ): Effect.Effect<ReadonlyMap<Oid, ObjectMeta>, StoreError> =>
    Effect.gen(function* () {
      const unique = Array.from(new Set(oids));
      const map = new Map<Oid, ObjectMeta>();
      if (unique.length === 0) {
        return map;
      }
      const rows = yield* sql.inChunks<ObjectMetaRow>(
        (ph) =>
          `SELECT oid, type, size, zsize, location FROM objects WHERE oid IN (${ph}) AND ${LIVE_OBJECTS}`,
        unique,
      );
      for (const row of rows) {
        map.set(row.oid, yield* metaFromRow(row));
      }
      return map;
    });

  const insertStagedOne = Effect.fn(function* (pushId: string, object: StagedObject) {
    // The probe and the freshening are one transaction, so a GC sweep
    // either deleted the row first (it is inserted again below) or keeps
    // it for this push (Jobs/Gc.ts).
    const existing = yield* sql.transactionSync((raw) => {
      freshenStagedSync(raw, [object.oid], pushId);
      // A row another push staged: this push owns it too (a crashed push's
      // included), so it goes live if either commits.
      shareStagedSync(raw, [object.oid], pushId);
      return raw.exec(`SELECT 1 FROM objects WHERE oid = ?`, object.oid).toArray()[0];
    });
    if (existing !== undefined) return "exists" as const;
    if (object.zdata.byteLength > R2_OFFLOAD_THRESHOLD) {
      // R2 write FIRST, then the metadata row — a crash between the two
      // leaves only a harmless R2 orphan. Each write has a key of its own:
      // GC may have queued the key of an earlier copy for deletion, and a
      // delayed delete must never remove this one.
      const key = objectWriteKey(repoId, object.oid);
      yield* runBlob(blobs.put(key, object.zdata), `blob put ${key}`);
      const inserted = yield* sql.transactionSync((raw) => {
        const written = raw.exec(
          `INSERT OR IGNORE INTO objects (oid, type, size, zsize, location, zdata, r2_key, staged_push)
             VALUES (?, ?, ?, ?, 'r2', NULL, ?, ?)`,
          object.oid,
          object.type,
          object.size,
          object.zdata.byteLength,
          key,
          pushId,
        ).rowsWritten;
        // Another push inserted it meanwhile: share that row (this key is
        // left for GC's orphan sweep).
        if (written === 0) shareStagedSync(raw, [object.oid], pushId);
        return written > 0;
      });
      return inserted ? ("inserted" as const) : ("exists" as const);
    }
    const inserted = yield* sql.transactionSync((raw) => {
      const written = raw.exec(
        `INSERT OR IGNORE INTO objects (oid, type, size, zsize, location, zdata, staged_push)
           VALUES (?, ?, ?, ?, 'row', ?, ?)`,
        object.oid,
        object.type,
        object.size,
        object.zdata.byteLength,
        toArrayBuffer(object.zdata),
        pushId,
      ).rowsWritten;
      if (written === 0) shareStagedSync(raw, [object.oid], pushId);
      return written > 0;
    });
    return inserted ? ("inserted" as const) : ("exists" as const);
  });

  const readZDataOf = (oid: Oid): Stream.Stream<Uint8Array, StoreError> =>
    Stream.unwrap(
      Effect.gen(function* () {
        const row = yield* requireRow(oid);
        switch (row.location) {
          case "row": {
            if (row.zdata === null) {
              return yield* StoreError.make({
                reason: `object ${oid} has location='row' but NULL zdata`,
              });
            }
            return Stream.succeed(new Uint8Array(row.zdata));
          }
          case "r2": {
            const body = yield* r2Body(oid, row.r2_key);
            return body.stream.pipe(
              Stream.mapError((error) =>
                StoreError.make({
                  reason: `R2 stream ${row.r2_key}: ${error.message}`,
                }),
              ),
            );
          }
          case "pack":
            return Stream.succeed(yield* packBytes(oid, row));
          default:
            return yield* StoreError.make({
              reason: `object ${oid} has unknown location '${row.location}'`,
            });
        }
      }),
    );

  const self: ObjectStore = {
    // ── ObjectSource (live objects only) ────────────────────────────────────
    has: (oid) =>
      sql
        .first<{ one: number }>(
          `SELECT 1 AS one FROM objects WHERE oid = ? AND ${LIVE_OBJECTS}`,
          oid,
        )
        .pipe(Effect.map((row) => row !== undefined)),

    filterExisting: (oids) =>
      Effect.gen(function* () {
        const unique = Array.from(new Set(oids));
        if (unique.length === 0) {
          return [];
        }
        const rows = yield* sql.inChunks<{ oid: string }>(
          (ph) => `SELECT oid FROM objects WHERE oid IN (${ph}) AND ${LIVE_OBJECTS}`,
          unique,
        );
        return rows.map((row) => row.oid);
      }),

    getMeta: (oid) =>
      Effect.gen(function* () {
        const row = yield* sql.first<ObjectMetaRow>(
          `SELECT oid, type, size, zsize, location FROM objects WHERE oid = ? AND ${LIVE_OBJECTS}`,
          oid,
        );
        if (row === undefined) {
          return undefined;
        }
        return yield* metaFromRow(row);
      }),

    readZData: readZDataOf,

    readContent: (oid) =>
      readZBytes(oid).pipe(
        Effect.flatMap((zdata) => Zlib.inflate(zdata).pipe(Effect.mapError(zlibToStore))),
      ),

    readContentBatch: (oids) =>
      Effect.gen(function* () {
        const out = new Map<Oid, Uint8Array>();
        const unique = Array.from(new Set(oids));
        if (unique.length === 0) return out;
        const rows = yield* sql.inChunks<ZDataRow>(
          (ph) =>
            `SELECT oid, location, zdata, r2_key, pack_id, pack_offset, zsize
               FROM objects WHERE oid IN (${ph}) AND ${LIVE_OBJECTS}`,
          unique,
        );
        const inflate = (z: Uint8Array) => Zlib.inflate(z).pipe(Effect.mapError(zlibToStore));
        // Pack-resident rows in pack order so consecutive window reads hit.
        const packRows = rows
          .filter((row) => row.location === "pack")
          .sort(
            (a, b) =>
              (a.pack_id ?? "").localeCompare(b.pack_id ?? "") ||
              (a.pack_offset ?? 0) - (b.pack_offset ?? 0),
          );
        for (const row of rows) {
          if (row.location === "row" && row.zdata !== null) {
            out.set(row.oid, yield* inflate(new Uint8Array(row.zdata)));
          } else if (row.location === "r2") {
            out.set(row.oid, yield* readZBytes(row.oid).pipe(Effect.flatMap(inflate)));
          }
        }
        for (const row of packRows) {
          out.set(row.oid, yield* inflate(yield* packBytes(row.oid, row)));
        }
        return out;
      }),

    packEntries: (entries) =>
      Stream.suspend(() => {
        // Locality order (DESIGN §22): a non-delta pack is order-free, so
        // emit SQLite rows in manifest order, then every pack-resident
        // object sorted by (pack, offset) so the window cache streams each
        // 4 MiB window exactly once, then the rare R2-offloaded objects.
        const byOid = new Map(entries.map((entry) => [entry.oid, entry]));
        const rowEntries: Array<ManifestEntry> = [];
        const packList: Array<ManifestEntry> = [];
        const r2Entries: Array<ManifestEntry> = [];
        for (const entry of entries) {
          (entry.location === "row"
            ? rowEntries
            : entry.location === "pack"
              ? packList
              : r2Entries
          ).push(entry);
        }
        const header = (entry: ManifestEntry) =>
          encodeTypeSize(entry.type as PackEntryType, entry.size);

        const rowStream = Stream.fromIterable(chunkArray(rowEntries, EMIT_BATCH)).pipe(
          Stream.mapEffect((run) =>
            Effect.gen(function* () {
              const rows = yield* sql.inChunks<{
                oid: string;
                zdata: ArrayBuffer | null;
              }>(
                (ph) => `SELECT oid, zdata FROM objects WHERE oid IN (${ph}) AND ${LIVE_OBJECTS}`,
                run.map((entry) => entry.oid),
              );
              const zdataOf = new Map(rows.map((row) => [row.oid, row.zdata]));
              const pieces: Array<Uint8Array> = [];
              for (const entry of run) {
                const zdata = zdataOf.get(entry.oid);
                if (zdata === undefined || zdata === null) {
                  // The manifest said 'row', but compaction may have moved
                  // the bytes to a pack between closure and emission (the
                  // alarm runs concurrently with fetches). Re-dispatch on
                  // the CURRENT location; only a truly absent object fails.
                  pieces.push(header(entry), yield* readZBytes(entry.oid));
                  continue;
                }
                pieces.push(header(entry), new Uint8Array(zdata));
              }
              return concatBytes(pieces);
            }),
          ),
        );

        // Pack runs (DESIGN §22.4): coords sorted by (pack, offset) and
        // grouped by 4 MiB window. Each group is ONE window fetch (with the
        // next window fetched concurrently — a cache hit on the following
        // step) and one synchronous slice loop: no per-object Effect call,
        // no per-object cache lookup. Objects that straddle a window edge
        // (rare) fall back to the ranged read in `packBytes`; pack order
        // is free, so they simply follow their window's run.
        const packStream = Stream.unwrap(
          Effect.gen(function* () {
            if (packList.length === 0) return Stream.empty;
            const coords = yield* sql.inChunks<{
              oid: string;
              pack_id: string | null;
              pack_offset: number | null;
              zsize: number;
              r2_key: string | null;
            }>(
              (ph) =>
                `SELECT oid, pack_id, pack_offset, zsize, r2_key FROM objects WHERE oid IN (${ph}) AND ${LIVE_OBJECTS}`,
              packList.map((entry) => entry.oid),
            );
            coords.sort(
              (a, b) =>
                (a.r2_key ?? "").localeCompare(b.r2_key ?? "") ||
                (a.pack_id ?? "").localeCompare(b.pack_id ?? "") ||
                (a.pack_offset ?? 0) - (b.pack_offset ?? 0),
            );
            type Coord = (typeof coords)[number];
            type Run = {
              readonly key: string;
              readonly window: number;
              readonly inside: Array<Coord>;
              readonly straddling: Array<Coord>;
            };
            const runs: Array<Run> = [];
            for (const coord of coords) {
              if (coord.pack_id === null || coord.pack_offset === null) {
                return yield* StoreError.make({
                  reason: `object ${coord.oid} is location='pack' without coordinates`,
                });
              }
              const key = packKeyOfRow(repoId, { pack_id: coord.pack_id, r2_key: coord.r2_key });
              const window = Math.floor(coord.pack_offset / WINDOW_BYTES);
              let run = runs[runs.length - 1];
              if (run === undefined || run.key !== key || run.window !== window) {
                run = { key, window, inside: [], straddling: [] };
                runs.push(run);
              }
              (coord.pack_offset + coord.zsize <= (window + 1) * WINDOW_BYTES
                ? run.inside
                : run.straddling
              ).push(coord);
            }
            const rowOf = (coord: Coord): ZDataRow => ({
              oid: coord.oid,
              location: "pack",
              zdata: null,
              r2_key: coord.r2_key,
              pack_id: coord.pack_id,
              pack_offset: coord.pack_offset,
              zsize: coord.zsize,
            });
            // Lookahead: the next PACK_LOOKAHEAD windows are fetched
            // concurrently with this one; each is a cache hit when its
            // turn comes. Bounded by WINDOW_CACHE_BYTES (8 windows).
            return Stream.fromIterable(
              runs.map((run, i) => [run, runs.slice(i + 1, i + 1 + PACK_LOOKAHEAD)] as const),
            ).pipe(
              Stream.mapEffect(([run, ahead]) =>
                Effect.gen(function* () {
                  const [slab] = yield* Effect.all(
                    [
                      readWindow(run.key, run.window),
                      ...ahead.map((next) => readWindow(next.key, next.window).pipe(Effect.ignore)),
                    ],
                    { concurrency: 1 + PACK_LOOKAHEAD },
                  );
                  const pieces = yield* Effect.sync(() => {
                    const out: Array<Uint8Array> = [];
                    for (const coord of run.inside) {
                      const entry = byOid.get(coord.oid);
                      if (entry === undefined) continue;
                      const at = coord.pack_offset! - slab.start;
                      out.push(header(entry), slab.bytes.subarray(at, at + coord.zsize));
                    }
                    return out;
                  });
                  for (const coord of run.straddling) {
                    const entry = byOid.get(coord.oid);
                    if (entry === undefined) continue;
                    pieces.push(header(entry), yield* packBytes(coord.oid, rowOf(coord)));
                  }
                  return concatBytes(pieces);
                }),
              ),
            );
          }),
        );

        const r2Stream = Stream.fromIterable(r2Entries).pipe(
          Stream.flatMap((entry) =>
            Stream.succeed(header(entry)).pipe(Stream.concat(readZDataOf(entry.oid))),
          ),
        );

        return rowStream.pipe(Stream.concat(packStream), Stream.concat(r2Stream));
      }),

    // ── Store-side surface ──────────────────────────────────────────────────
    getMetaBatch,

    insertStagedBatch: Effect.fn(function* (pushId: string, objects: ReadonlyArray<StagedObject>) {
      if (objects.length === 0) return;
      const inline: Array<StagedObject> = [];
      const promoted: Array<StagedObject> = [];
      for (const object of objects) {
        if (object.pack !== undefined) {
          promoted.push(object);
        } else if (object.zdata.byteLength > R2_OFFLOAD_THRESHOLD) {
          yield* insertStagedOne(pushId, object);
        } else {
          inline.push(object);
        }
      }
      if (promoted.length > 0) {
        // Rows that point into a pack already in blob storage: no BLOB
        // written to SQLite at all. 7 bindings per row → 14 rows per
        // statement under the 100-parameter cap.
        const sorted = [...promoted].sort((a, b) => (a.oid < b.oid ? -1 : a.oid > b.oid ? 1 : 0));
        yield* sql.transactionSync((raw) => {
          // A row these duplicate is kept by GC from here on (Jobs/Gc.ts).
          freshenStagedSync(
            raw,
            sorted.map((object) => object.oid),
            pushId,
          );
          let changed = 0;
          for (let at = 0; at < sorted.length; at += 14) {
            const part = sorted.slice(at, at + 14);
            const values = part.map(() => "(?, ?, ?, ?, 'pack', NULL, ?, ?, ?)").join(", ");
            const bindings: Array<string | number> = [];
            for (const object of part) {
              bindings.push(
                object.oid,
                object.type,
                object.size,
                object.zsize ?? object.zdata.byteLength,
                object.pack!.packId,
                object.pack!.offset,
                pushId,
              );
            }
            const rowsWritten = raw.exec(
              `INSERT OR IGNORE INTO objects (oid, type, size, zsize, location, zdata, pack_id, pack_offset, staged_push) VALUES ${values}`,
              ...bindings,
            ).rowsWritten;
            // Rows another push staged: shared, in this transaction.
            if (rowsWritten < part.length)
              shareStagedSync(
                raw,
                part.map((object) => object.oid),
                pushId,
              );
            changed += rowsWritten;
          }
          return changed;
        });
      }
      if (inline.length === 0) return;

      // One transaction for the whole batch: `INSERT OR IGNORE` needs no
      // existence probe, and a single commit replaces one per object.
      // Sorted by oid: the table is WITHOUT ROWID keyed by oid, so inserting
      // in key order turns a batch into sequential B-tree appends instead of
      // random page splits.
      const rows = inline
        .map((object) => ({
          oid: object.oid,
          type: object.type,
          size: object.size,
          zsize: object.zdata.byteLength,
          zdata: toArrayBuffer(object.zdata),
        }))
        .sort((a, b) => (a.oid < b.oid ? -1 : a.oid > b.oid ? 1 : 0));
      // Multi-row INSERTs (DESIGN §22.4): one statement per STAGE_INSERT_ROWS
      // rows instead of one per row. On production CPU each statement
      // execution costs far more than binding six more parameters, and
      // staging was the largest slice of a push's ingest (7 s of 30 s).
      yield* sql.transactionSync((raw) => {
        // A row these duplicate is kept by GC from here on (Jobs/Gc.ts).
        freshenStagedSync(
          raw,
          rows.map((row) => row.oid),
          pushId,
        );
        let changed = 0;
        for (let at = 0; at < rows.length; at += STAGE_INSERT_ROWS) {
          const part = rows.slice(at, at + STAGE_INSERT_ROWS);
          const values = part.map(() => "(?, ?, ?, ?, 'row', ?, ?)").join(", ");
          const bindings: Array<string | number | ArrayBuffer> = [];
          for (const row of part) {
            bindings.push(row.oid, row.type, row.size, row.zsize, row.zdata, pushId);
          }
          const cursor = raw.exec(
            `INSERT OR IGNORE INTO objects (oid, type, size, zsize, location, zdata, staged_push) VALUES ${values}`,
            ...bindings,
          );
          // Only when INSERT OR IGNORE skipped rows can some belong to
          // another push still staging (or crashed): shared, in this
          // transaction, so that push cannot abort them away in between.
          if (cursor.rowsWritten < part.length)
            shareStagedSync(
              raw,
              part.map((row) => row.oid),
              pushId,
            );
          changed += cursor.rowsWritten;
        }
        return changed;
      });
    }),
    readPrepared: (pushId, oid, maxBytes) =>
      Effect.gen(function* () {
        if (!Number.isSafeInteger(maxBytes) || maxBytes < 0)
          return yield* StoreError.make({ reason: "invalid object size limit" });
        const row = yield* sql.first<ObjectMetaRow>(
          `SELECT oid, type, size, zsize, location FROM objects WHERE oid = ? AND (${LIVE_OBJECTS} OR ${STAGED_BY})`,
          oid,
          pushId,
          pushId,
        );
        if (row === undefined) return undefined;
        const meta = yield* metaFromRow(row);
        if (meta.size > maxBytes)
          return yield* StoreError.make({
            reason: `object exceeds ${maxBytes} byte read limit`,
          });
        const zdata = yield* readZBytes(oid, pushId);
        const content = yield* Zlib.inflate(zdata).pipe(Effect.mapError(zlibToStore));
        return { type: meta.type, content };
      }),

    readBase: (oid) =>
      self
        .getMeta(oid)
        .pipe(
          Effect.flatMap((meta) =>
            meta === undefined
              ? Effect.undefined
              : self.readContent(oid).pipe(Effect.map((content) => ({ type: meta.type, content }))),
          ),
        ),
    insertStaged: insertStagedOne,

    missingObjects: (oids, pushId) =>
      Effect.gen(function* () {
        const unique = Array.from(new Set(oids));
        if (unique.length === 0) {
          return [];
        }
        // One transaction with the freshening: a GC sweep either deleted an
        // object first (it is reported missing) or keeps it for this push
        // (Jobs/Gc.ts). One the sweep in progress may have partly deleted
        // (its closure) is reported missing too, and the client resends it.
        const present = yield* sql.transactionSync((raw) => {
          const doomed = doomedSync(raw, unique);
          const usable = doomed.size === 0 ? unique : unique.filter((oid) => !doomed.has(oid));
          freshenSync(raw, usable);
          const found = new Set<string>();
          for (let at = 0; at < usable.length; at += 98) {
            const part = usable.slice(at, at + 98);
            for (const row of raw
              .exec<{ oid: string }>(
                `SELECT oid FROM objects WHERE oid IN (${part.map(() => "?").join(", ")}) AND (${LIVE_OBJECTS} OR ${STAGED_BY})`,
                ...part,
                pushId,
                pushId,
              )
              .toArray())
              found.add(row.oid);
          }
          return found;
        });
        return unique.filter((oid) => !present.has(oid));
      }),
  };
  return self;
};

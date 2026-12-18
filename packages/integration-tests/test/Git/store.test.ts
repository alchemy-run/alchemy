import { execFileSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { deflateSync } from "node:zlib";
import { BlobStoreError } from "@alchemy.run/git/BlobStore";
import {
  runCompactJob,
  runGeometricMergeJob,
  shouldCompact,
  BLOB_TYPE,
} from "@alchemy.run/git/Jobs/Compact";
import { backfillForkPackKeys, snapshotStream } from "@alchemy.run/git/Jobs/Fork";
import {
  beginGcRun,
  childrenOfContent,
  flushPendingDeletes,
  GC_SWEEP_CUTOFF_KEY,
  stepGc,
  type GcJobOptions,
  type GcRunState,
} from "@alchemy.run/git/Jobs/Gc";
/**
 * Object store unit tests (packages/git/src/Store/ObjectStore.ts, Jobs/Compact.ts)
 * over the bun:sqlite + in-memory blob harness. Every emitted pack is
 * re-parsed by the real pack parser, so the bytes — not just the counts —
 * are verified.
 */
import {
  encodeTypeSize,
  makeSha1,
  hashObject,
  type Oid,
  type ObjectType,
} from "@alchemy.run/git/Protocol/ObjectCodec";
import { bufferRandomAccess, ingestPack } from "@alchemy.run/git/Protocol/PackParser";
import { packHeader } from "@alchemy.run/git/Protocol/PackWriter";
import { StoreError } from "@alchemy.run/git/Protocol/Store";
import type { ManifestEntry } from "@alchemy.run/git/Protocol/Store";
import * as Zlib from "@alchemy.run/git/Protocol/Zlib";
import { incomingScratchKey, packKey, packKeyOf, wirePackId } from "@alchemy.run/git/Store/Keys";
import {
  makeObjectStore,
  commitStagedSync,
  releaseStagedSync,
  STAGE_INSERT_ROWS,
  WINDOW_BYTES,
  WINDOW_CACHE_BYTES,
} from "@alchemy.run/git/Store/ObjectStore";
import { initRepoSchema, type SqlClient } from "@alchemy.run/git/Store/Sql";
import { describe, expect, test } from "@alchemy.run/test";
import { RuntimeContext } from "alchemy/RuntimeContext";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import { concat, verifyPack } from "./harness/pack.ts";
import { makeMemoryBlobStore, makeTestSqlClient } from "./harness/store.ts";

const REPO = "01TESTREPO0000000000000000";

/** Runs an effect, surfacing typed failures with their fields (not just `message`). */
const run = <A>(effect: Effect.Effect<A, unknown, RuntimeContext>) =>
  Effect.runPromise(
    effect.pipe(
      Effect.provide(RuntimeContext.phantom),
      Effect.mapError((e) =>
        e instanceof Error && !("reason" in e) ? e : new Error(JSON.stringify(e)),
      ),
    ),
  );

/** Incompressible bytes; `seed` only guarantees distinct content per call. */
const bytes = (n: number, seed: number) => {
  const out = new Uint8Array(n);
  for (let at = 0; at < n; at += 65536) {
    crypto.getRandomValues(out.subarray(at, Math.min(at + 65536, n)));
  }
  out[0] = seed & 0xff;
  return out;
};

interface Fixture {
  readonly oid: Oid;
  readonly type: ObjectType;
  readonly content: Uint8Array;
  readonly zdata: Uint8Array;
}

const makeFixture = (type: ObjectType, content: Uint8Array) =>
  Effect.gen(function* () {
    const oid = yield* hashObject(type, content);
    const zdata = yield* Zlib.deflate(content);
    return { oid, type, content, zdata } satisfies Fixture;
  });

/** A repo with `blobs` incompressible blobs of `blobSize` and `trees` small trees. */
const seedRepo = (options: { blobs: number; blobSize: number; trees: number }) =>
  Effect.gen(function* () {
    const sql = makeTestSqlClient();
    const blobs = makeMemoryBlobStore();
    const store = makeObjectStore({ sql, blobs, repoId: REPO });
    const fixtures: Array<Fixture> = [];
    for (let i = 0; i < options.blobs; i++) {
      fixtures.push(yield* makeFixture(3, bytes(options.blobSize, i + 1)));
    }
    for (let i = 0; i < options.trees; i++) {
      // Not a real tree encoding; the store never parses tree bytes here.
      fixtures.push(yield* makeFixture(2, new TextEncoder().encode(`tree ${i} ${"x".repeat(40)}`)));
    }
    yield* sql.transactionSync((raw) => {
      for (const f of fixtures) {
        raw.exec(
          `INSERT INTO objects (oid, type, size, zsize, location, zdata) VALUES (?, ?, ?, ?, 'row', ?)`,
          f.oid,
          f.type,
          f.content.length,
          f.zdata.length,
          f.zdata.buffer.slice(f.zdata.byteOffset, f.zdata.byteOffset + f.zdata.byteLength),
        );
      }
    });
    return { sql, blobs, store, fixtures };
  });

const manifestOf = (fixtures: ReadonlyArray<Fixture>, location: ManifestEntry["location"]) =>
  fixtures.map((f): ManifestEntry => ({
    oid: f.oid,
    type: f.type,
    size: f.content.length,
    zsize: f.zdata.length,
    location,
  }));

/** Emits a full pack (header + entries + trailer) through `packEntries`. */
const buildPack = (
  store: ReturnType<typeof makeObjectStore>,
  entries: ReadonlyArray<ManifestEntry>,
) =>
  Effect.gen(function* () {
    const body = Array.from(yield* Stream.runCollect(store.packEntries(entries)));
    const head = packHeader(entries.length);
    const sha = makeSha1();
    sha.update(head);
    for (const b of body) sha.update(b);
    return concat([head, ...body, sha.digest()]);
  });

/** Parses a pack with the real parser and returns the oids it yields. */
const parsePack = (pack: Uint8Array, store: ReturnType<typeof makeObjectStore>) =>
  Effect.gen(function* () {
    const seen = new Map<string, number>();
    const summary = yield* ingestPack({
      source: bufferRandomAccess(pack),
      store,
      sink: (entry) =>
        Effect.sync(() => {
          seen.set(entry.oid, entry.size);
        }),
    });
    return { count: summary.count, seen };
  });

const compactAll = (
  sql: ReturnType<typeof makeTestSqlClient>,
  blobs: ReturnType<typeof makeMemoryBlobStore>,
  maxObjects = 100,
) =>
  Effect.gen(function* () {
    const packIds: Array<string> = [];
    for (;;) {
      const out = yield* runCompactJob({
        repoId: REPO,
        sql,
        blobs,
        maxObjects,
        maxBytes: 64 * 1024 * 1024,
      });
      if (out.packId !== undefined) packIds.push(out.packId);
      if (!out.more) break;
    }
    return packIds;
  });

describe("compaction is blob-only", { tags: ["unit", "local"] }, () => {
  test("shouldCompact ignores commits/trees; runCompactJob leaves them as rows", async () => {
    await run(
      Effect.gen(function* () {
        const { sql, blobs, fixtures } = yield* seedRepo({ blobs: 5, blobSize: 100, trees: 50 });
        expect(BLOB_TYPE).toBe(3);
        // 55 rows total, but only 5 blobs: below a count threshold of 10.
        expect(yield* shouldCompact(sql, { countThreshold: 10, bytesThreshold: 1 << 30 })).toBe(
          false,
        );
        expect(yield* shouldCompact(sql, { countThreshold: 5, bytesThreshold: 1 << 30 })).toBe(
          true,
        );
        const packs = yield* compactAll(sql, blobs);
        expect(packs.length).toBe(1);
        const rows = yield* sql.all<{ location: string; type: number; n: number }>(
          `SELECT location, type, COUNT(*) AS n FROM objects GROUP BY location, type ORDER BY location, type`,
        );
        expect(rows).toEqual([
          { location: "pack", type: 3, n: 5 },
          { location: "row", type: 2, n: 50 },
        ]);
        expect(yield* runCompactJob({ repoId: REPO, sql, blobs })).toMatchObject({
          moved: 0,
          more: false,
        });
        expect(fixtures.length).toBe(55);
      }),
    );
  });
});

describe("packEntries", { tags: ["unit", "local"] }, () => {
  test(
    "rows + multi-window pack (with straddling objects) emit a pack the parser accepts",
    async () => {
      await run(
        Effect.gen(function* () {
          // 300 × 30 KiB incompressible ≈ 9 MiB → 3 windows, with objects
          // straddling both window edges.
          const { sql, blobs, store, fixtures } = yield* seedRepo({
            blobs: 300,
            blobSize: 30 * 1024,
            trees: 40,
          });
          const packs = yield* compactAll(sql, blobs, 1000); // one pack
          expect(packs.length).toBe(1);
          const packBytes = blobs.objects.get(packKey(REPO, packs[0]!))!;
          expect(packBytes.length).toBeGreaterThan(2 * WINDOW_BYTES); // 3 windows
          const coords = yield* sql.all<{ pack_id: string; n: number }>(
            `SELECT pack_id, COUNT(*) AS n FROM objects WHERE location='pack' GROUP BY pack_id`,
          );
          expect(coords.map((c) => c.n)).toEqual([300]);

          // Manifest in the order a closure would produce (trees first).
          const entries = [
            ...manifestOf(
              fixtures.filter((f) => f.type === 2),
              "row",
            ),
            ...manifestOf(
              fixtures.filter((f) => f.type === 3),
              "pack",
            ),
          ];
          blobs.gets.length = 0;
          const pack = yield* buildPack(store, entries);
          expect(verifyPack(pack).error).toBeUndefined();
          const parsed = yield* parsePack(pack, store);
          expect(parsed.count).toBe(340);
          expect(parsed.seen.size).toBe(340);
          for (const f of fixtures) expect(parsed.seen.get(f.oid)).toBe(f.content.length);

          // One ranged GET per window touched, not per object.
          const windowGets = blobs.gets.filter((g) => g.length === WINDOW_BYTES);
          const straddleGets = blobs.gets.filter((g) => g.length !== WINDOW_BYTES);
          expect(windowGets.length).toBe(3);
          expect(straddleGets.length).toBeLessThanOrEqual(2); // ≤ one per window edge
        }),
      );
    },
    { timeout: 60_000 },
  );

  test("a manifest entry that compaction moved after the closure is still emitted (re-dispatch)", async () => {
    await run(
      Effect.gen(function* () {
        const { sql, blobs, store, fixtures } = yield* seedRepo({
          blobs: 20,
          blobSize: 2048,
          trees: 3,
        });
        // The closure saw everything as rows…
        const entries = manifestOf(fixtures, "row");
        // …then compaction ran before emission.
        yield* compactAll(sql, blobs);
        const pack = yield* buildPack(store, entries);
        expect(verifyPack(pack).error).toBeUndefined();
        const parsed = yield* parsePack(pack, store);
        expect(parsed.seen.size).toBe(23);
      }),
    );
  });

  test("a truly absent object fails the stream instead of emitting a short pack", async () => {
    await run(
      Effect.gen(function* () {
        const { store, fixtures } = yield* seedRepo({ blobs: 2, blobSize: 100, trees: 0 });
        const ghost = { ...manifestOf(fixtures, "row")[0]!, oid: "0".repeat(40) as Oid };
        const result = yield* Effect.result(Stream.runCollect(store.packEntries([ghost])));
        expect(result._tag).toBe("Failure");
      }),
    );
  });
});

describe("readContentBatch", { tags: ["unit", "local"] }, () => {
  test("returns inflated content for rows and packed objects alike", async () => {
    await run(
      Effect.gen(function* () {
        const { sql, blobs, store, fixtures } = yield* seedRepo({
          blobs: 30,
          blobSize: 512,
          trees: 10,
        });
        yield* compactAll(sql, blobs);
        const out = yield* store.readContentBatch(fixtures.map((f) => f.oid));
        expect(out.size).toBe(40);
        for (const f of fixtures) {
          expect(Array.from(out.get(f.oid)!)).toEqual(Array.from(f.content));
        }
      }),
    );
  });
});

describe("window cache", { tags: ["unit", "local"] }, () => {
  test(
    "is bounded by WINDOW_CACHE_BYTES: re-reading the first of nine windows refetches",
    async () => {
      await run(
        Effect.gen(function* () {
          // 36 × 1 MiB incompressible → one 36 MiB pack = 9 windows > 8 cached.
          const { sql, blobs, store, fixtures } = yield* seedRepo({
            blobs: 36,
            blobSize: 1024 * 1024,
            trees: 0,
          });
          const out = yield* runCompactJob({
            repoId: REPO,
            sql,
            blobs,
            maxObjects: 100,
            maxBytes: 64 * 1024 * 1024,
          });
          expect(out.moved).toBe(36);
          expect(WINDOW_CACHE_BYTES / WINDOW_BYTES).toBe(8);
          const sorted = [...fixtures];
          const order = yield* sql.all<{ oid: string; pack_offset: number; zsize: number }>(
            `SELECT oid, pack_offset, zsize FROM objects ORDER BY pack_offset`,
          );
          const byOid = new Map(sorted.map((f) => [f.oid, f]));
          const first = byOid.get(order[0]!.oid as Oid)!;
          // An object lying entirely inside window 7 (objects that straddle a
          // window edge take a ranged read that bypasses the cache by design).
          const inside7 = order.find(
            (r) =>
              Math.floor(r.pack_offset / WINDOW_BYTES) === 7 &&
              r.pack_offset + r.zsize <= 8 * WINDOW_BYTES,
          )!;
          const last = byOid.get(inside7.oid as Oid)!;
          blobs.gets.length = 0;
          yield* store.readContentBatch([first.oid]);
          const afterFirst = blobs.gets.length;
          expect(afterFirst).toBeGreaterThanOrEqual(1);
          // Touch every window.
          yield* store.readContentBatch(order.map((r) => r.oid as Oid));
          blobs.gets.length = 0;
          // The first window has been evicted (9 > 8): reading it fetches again.
          yield* store.readContentBatch([first.oid]);
          expect(blobs.gets.length).toBeGreaterThanOrEqual(1);
          // The last window is still hot: no fetch.
          blobs.gets.length = 0;
          yield* store.readContentBatch([last.oid]);
          expect(blobs.gets.length).toBe(0);
        }),
      );
    },
    { timeout: 60_000 },
  );
});

describe("insertStagedBatch", { tags: ["unit", "local"] }, () => {
  test("stages a batch with multi-row inserts; staged rows are invisible to live reads", async () => {
    await run(
      Effect.gen(function* () {
        const sql = makeTestSqlClient();
        const store = makeObjectStore({ sql, blobs: makeMemoryBlobStore(), repoId: REPO });
        const objects = [];
        for (let i = 0; i < STAGE_INSERT_ROWS * 2 + 7; i++) {
          const f = yield* makeFixture(3, bytes(64, i + 1));
          objects.push({ oid: f.oid, type: f.type, size: f.content.length, zdata: f.zdata });
        }
        yield* store.insertStagedBatch("push-A", objects);
        const staged = yield* sql.first<{ n: number }>(
          `SELECT COUNT(*) AS n FROM objects WHERE staged_push = 'push-A'`,
        );
        expect(staged?.n).toBe(objects.length);
        expect(yield* store.has(objects[0]!.oid)).toBe(false);
      }),
    );
  });

  test("a committed push's rows are live before the flip, cannot be adopted, and GC flips them (DESIGN §22.14)", async () => {
    await run(
      Effect.gen(function* () {
        const sql = makeTestSqlClient();
        const store = makeObjectStore({ sql, blobs: makeMemoryBlobStore(), repoId: REPO });
        const objects = [];
        for (let i = 0; i < 6; i++) {
          const f = yield* makeFixture(3, bytes(64, i + 300));
          objects.push({ oid: f.oid, type: f.type, size: f.content.length, zdata: f.zdata });
        }
        yield* sql.run(
          `INSERT INTO pushes (push_id, started_at, state) VALUES ('push-live', ?, 'committed')`,
          Date.now(),
        );
        yield* store.insertStagedBatch("push-live", objects);
        // Live for readers although `staged_push` is still set.
        expect(yield* store.has(objects[0]!.oid)).toBe(true);
        const missing = yield* store.missingObjects(
          objects.map((o) => o.oid),
          "push-other",
        );
        expect(missing).toEqual([]);
        // A later push re-staging the same oids must not steal them.
        yield* store.insertStagedBatch("push-other", objects.slice(0, 3));
        const still = yield* sql.first<{ n: number }>(
          `SELECT COUNT(*) AS n FROM objects WHERE staged_push = 'push-live'`,
        );
        expect(still?.n).toBe(6);
        // The deferred flip (here: what GC does) nulls the column.
        yield* sql.run(
          `UPDATE objects SET staged_push = NULL WHERE staged_push IN (SELECT push_id FROM pushes WHERE state = 'committed')`,
        );
        const flipped = yield* sql.first<{ n: number }>(
          `SELECT COUNT(*) AS n FROM objects WHERE staged_push IS NULL`,
        );
        expect(flipped?.n).toBe(6);
        expect(yield* store.has(objects[5]!.oid)).toBe(true);
      }),
    );
  });

  test("rows left by a crashed push are adopted; live objects are left alone", async () => {
    await run(
      Effect.gen(function* () {
        const sql = makeTestSqlClient();
        const store = makeObjectStore({ sql, blobs: makeMemoryBlobStore(), repoId: REPO });
        const objects = [];
        for (let i = 0; i < 10; i++) {
          const f = yield* makeFixture(3, bytes(64, i + 100));
          objects.push({ oid: f.oid, type: f.type, size: f.content.length, zdata: f.zdata });
        }
        yield* store.insertStagedBatch("push-crashed", objects.slice(0, 4));
        yield* store.insertStagedBatch("push-B", objects);
        yield* sql.transactionSync((raw) => releaseStagedSync(raw, "push-crashed"));
        const byPush = yield* sql.all<{ staged_push: string; n: number }>(
          `SELECT staged_push, COUNT(*) AS n FROM objects GROUP BY staged_push`,
        );
        expect(byPush).toEqual([{ staged_push: "push-B", n: 10 }]);
        yield* sql.run(`UPDATE objects SET staged_push = NULL WHERE oid = ?`, objects[0]!.oid);
        yield* store.insertStagedBatch("push-C", objects.slice(0, 2));
        const live = yield* sql.first<{ staged_push: string | null }>(
          `SELECT staged_push FROM objects WHERE oid = ?`,
          objects[0]!.oid,
        );
        expect(live?.staged_push).toBeNull();
        const other = yield* sql.first<{ staged_push: string | null }>(
          `SELECT staged_push FROM objects WHERE oid = ?`,
          objects[1]!.oid,
        );
        expect(other?.staged_push).toBe("push-B");
        expect(yield* sql.all(`SELECT oid FROM staged_owners WHERE push_id = 'push-C'`)).toEqual([
          { oid: objects[1]!.oid },
        ]);
      }),
    );
  });
});

describe("promoted wire packs (DESIGN §22.5)", { tags: ["unit", "local"] }, () => {
  /** Lays fixtures out the way a wire pack does: typeSize header + zdata per entry. */
  const layout = (fixtures: ReadonlyArray<Fixture>, base: number) => {
    const pieces: Array<Uint8Array> = [new Uint8Array(base)];
    const offsets = new Map<Oid, number>();
    let at = base;
    for (const f of fixtures) {
      const head = encodeTypeSize(f.type as 3, f.content.length);
      pieces.push(head, f.zdata);
      offsets.set(f.oid, at + head.length);
      at += head.length + f.zdata.length;
    }
    return { bytes: concat(pieces), offsets };
  };

  test("rows staged as pack references read back through the wire key on every path", async () => {
    await run(
      Effect.gen(function* () {
        const sql = makeTestSqlClient();
        const blobs = makeMemoryBlobStore();
        const store = makeObjectStore({ sql, blobs, repoId: REPO });
        const fixtures: Array<Fixture> = [];
        for (let i = 0; i < 40; i++) fixtures.push(yield* makeFixture(3, bytes(3000, i + 1)));
        const packId = wirePackId("01RECEIVE00000000000000000");
        const { bytes: wire, offsets } = layout(fixtures, 137); // 137 bytes of pkt-line commands first
        yield* blobs.put(packKeyOf(REPO, packId), wire);
        expect(packKeyOf(REPO, packId)).toContain("/incoming/");
        yield* store.insertStagedBatch(
          "push-P",
          fixtures.map((f) => ({
            oid: f.oid,
            type: f.type,
            size: f.content.length,
            zdata: f.zdata,
            pack: { packId, offset: offsets.get(f.oid)! },
          })),
        );
        const staged = yield* sql.all<{ location: string; n: number; withBlob: number }>(
          `SELECT location, COUNT(*) AS n, SUM(zdata IS NOT NULL) AS withBlob FROM objects GROUP BY location`,
        );
        expect(staged).toEqual([{ location: "pack", n: 40, withBlob: 0 }]);
        yield* sql.run(`UPDATE objects SET staged_push = NULL WHERE staged_push = 'push-P'`);
        // Single reads, batched reads, and pack emission all resolve the wire key.
        const one = yield* store.readContent(fixtures[7]!.oid);
        expect(Array.from(one)).toEqual(Array.from(fixtures[7]!.content));
        const many = yield* store.readContentBatch(fixtures.map((f) => f.oid));
        expect(many.size).toBe(40);
        const pack = yield* buildPack(store, manifestOf(fixtures, "pack"));
        expect(verifyPack(pack).error).toBeUndefined();
        const parsed = yield* parsePack(
          pack,
          makeObjectStore({ sql: makeTestSqlClient(), blobs: makeMemoryBlobStore(), repoId: "X" }),
        );
        expect(parsed.seen.size).toBe(40);
      }),
    );
  });

  test("compaction leaves promoted rows alone; geometric merge REWRITES a wire pack into the merged pack", async () => {
    await run(
      Effect.gen(function* () {
        const { sql, blobs, store, fixtures } = yield* seedRepo({
          blobs: 30,
          blobSize: 2000,
          trees: 3,
        });
        const promotedFixtures: Array<Fixture> = [];
        for (let i = 0; i < 12; i++)
          promotedFixtures.push(yield* makeFixture(3, bytes(2000, i + 500)));
        const packId = wirePackId("01RECEIVE00000000000000001");
        // The wire object carries junk around the referenced spans (a real
        // one carries trees, commits and delta entries): only spans move.
        const { bytes: wire, offsets } = layout(promotedFixtures, 333);
        const withJunk = concat([wire, bytes(5000, 9)]);
        yield* blobs.put(packKeyOf(REPO, packId), withJunk);
        yield* store.insertStagedBatch(
          "push-Q",
          promotedFixtures.map((f) => ({
            oid: f.oid,
            type: f.type,
            size: f.content.length,
            zdata: f.zdata,
            pack: { packId, offset: offsets.get(f.oid)! },
          })),
        );
        yield* sql.run(`UPDATE objects SET staged_push = NULL`);
        const p1 = yield* runCompactJob({
          repoId: REPO,
          sql,
          blobs,
          maxObjects: 15,
          maxBytes: 1 << 30,
        });
        const p2 = yield* runCompactJob({
          repoId: REPO,
          sql,
          blobs,
          maxObjects: 15,
          maxBytes: 1 << 30,
        });
        expect(p1.moved + p2.moved).toBe(30);
        const merge = yield* runGeometricMergeJob({ repoId: REPO, sql, blobs });
        expect(merge.packs).toBe(3);
        const queued = yield* sql.all<{ key: string }>(`SELECT key FROM gc_pending_delete`);
        expect(queued.map((row) => row.key).sort()).toEqual([...merge.pendingDelete].sort());
        expect(merge.pendingDelete).toContain(packKeyOf(REPO, packId));
        const packs = yield* sql.all<{ pack_id: string; n: number }>(
          `SELECT pack_id, COUNT(*) AS n FROM objects WHERE location = 'pack' GROUP BY pack_id`,
        );
        expect(packs).toEqual([{ pack_id: merge.packId, n: 42 }]);
        // The merged pack is a clean packfile the parser accepts, and every
        // object — promoted ones included — reads back through it.
        const merged = blobs.objects.get(packKey(REPO, merge.packId!))!;
        expect(verifyPack(merged)).toEqual({ objects: 42 });
        const all = yield* store.readContentBatch(
          [...fixtures, ...promotedFixtures].map((f) => f.oid),
        );
        expect(all.size).toBe(45);
        for (const f of promotedFixtures)
          expect(Array.from(all.get(f.oid)!)).toEqual(Array.from(f.content));
      }),
    );
  });
});

describe("prepared object view", { tags: ["unit", "local"] }, () => {
  test("reads only its own staged objects and live objects, with a size cap", () =>
    run(
      Effect.gen(function* () {
        const sql = makeTestSqlClient();
        const store = makeObjectStore({ sql, blobs: makeMemoryBlobStore(), repoId: REPO });
        const own = yield* makeFixture(3, new TextEncoder().encode("own"));
        const other = yield* makeFixture(3, new TextEncoder().encode("other"));
        yield* store.insertStaged("mine", { ...own, size: own.content.length });
        yield* store.insertStaged("theirs", { ...other, size: other.content.length });
        expect(yield* store.getMeta(own.oid)).toBeUndefined();
        expect((yield* store.readPrepared("mine", own.oid, 3))?.content).toEqual(own.content);
        expect(yield* store.readPrepared("mine", other.oid, 100)).toBeUndefined();
        const tooBig = yield* Effect.result(store.readPrepared("mine", own.oid, 2));
        expect(tooBig._tag).toBe("Failure");
      }),
    ));
});

const blobObject = (content: Uint8Array) => ({
  oid: createHash("sha1").update(`blob ${content.length}\0`).update(content).digest("hex") as never,
  type: 3 as never,
  size: content.length,
  zdata: new Uint8Array(deflateSync(content)),
});

describe("pushes staging the same new object", { tags: ["unit", "local"] }, () => {
  test("keeps it whichever of them aborts", async () => {
    const sql = makeTestSqlClient();
    const store = makeObjectStore({ sql, blobs: makeMemoryBlobStore(), repoId: "repo1" });
    const small = blobObject(randomBytes(5000));
    const big = blobObject(randomBytes(1_500_000));
    const oids = [small.oid as string, big.oid as string];
    const begin = (push: string) =>
      run(
        sql.run(`INSERT INTO pushes (push_id, started_at, state) VALUES (?, 0, 'staging')`, push),
      );
    // The storage steps of the ref transaction and of `abortPush`.
    const commit = (push: string) =>
      run(
        sql.transactionSync((raw) => {
          commitStagedSync(raw, push);
          raw.exec(`UPDATE pushes SET state = 'committed' WHERE push_id = ?`, push);
        }),
      );
    const abort = (push: string) =>
      run(
        sql.transactionSync((raw) => {
          releaseStagedSync(raw, push);
          raw.exec(`DELETE FROM pushes WHERE push_id = ?`, push);
        }),
      );
    const stage = async (push: string) => {
      await run(store.insertStagedBatch(push, [small]));
      await run(store.insertStaged(push, big));
    };
    const live = async (oid: string) =>
      (
        await run(
          sql.all(
            `SELECT 1 FROM objects WHERE oid = ? AND (staged_push IS NULL OR staged_push IN (SELECT push_id FROM pushes WHERE state = 'committed'))`,
            oid,
          ),
        )
      ).length === 1;
    const present = async (oid: string) =>
      (await run(sql.all(`SELECT 1 FROM objects WHERE oid = ?`, oid))).length === 1;
    const clear = () => run(sql.run(`DELETE FROM objects`));

    // The first commits (its branch names the objects); the second loses the race and aborts.
    await begin("p1");
    await begin("p2");
    await stage("p1");
    await stage("p2");
    for (const push of ["p1", "p2"])
      for (const oid of oids)
        expect(await run(store.readPrepared(push, oid as never, 10_000_000))).toBeDefined();
    expect(await run(store.missingObjects(oids as never, "p1"))).toEqual([]);
    expect(await run(store.missingObjects(oids as never, "p2"))).toEqual([]);
    await commit("p1");
    await abort("p2");
    for (const oid of oids) expect(await live(oid)).toBe(true);
    await clear();

    // The first aborts; the second commits.
    await begin("p3");
    await begin("p4");
    await stage("p3");
    await stage("p4");
    await abort("p3");
    for (const oid of oids) expect(await present(oid)).toBe(true);
    await commit("p4");
    for (const oid of oids) expect(await live(oid)).toBe(true);
    await clear();

    // Both abort: gone, with no owner left behind.
    await begin("p5");
    await begin("p6");
    await stage("p5");
    await stage("p6");
    await abort("p6");
    await abort("p5");
    for (const oid of oids) expect(await present(oid)).toBe(false);
    expect(await run(sql.all(`SELECT * FROM staged_owners`))).toEqual([]);
  });
});

const HOUR = 60 * 60 * 1000;
const git = (cwd: string, ...args: Array<string>) =>
  execFileSync("git", ["-C", cwd, ...args], {
    maxBuffer: 1 << 30,
    env: {
      ...process.env,
      GIT_CONFIG_GLOBAL: "/dev/null",
      GIT_AUTHOR_DATE: "2026-01-01T00:00:00Z",
      GIT_COMMITTER_DATE: "2026-01-01T00:00:00Z",
    },
  })
    .toString()
    .trim();

const TYPES: Record<string, number> = { commit: 1, tree: 2, blob: 3, tag: 4 };

const readAllObjects = (repo: string) => {
  const metas = git(
    repo,
    "cat-file",
    "--batch-all-objects",
    "--batch-check=%(objectname) %(objecttype) %(objectsize)",
  )
    .split("\n")
    .map((line) => line.split(" "));
  const batch = execFileSync("git", ["-C", repo, "cat-file", "--batch"], {
    input: metas.map((m) => m[0]).join("\n") + "\n",
    maxBuffer: 1 << 30,
  });
  let at = 0;
  return metas.map(([oid, type, size]) => {
    at = batch.indexOf(10, at) + 1;
    const content = new Uint8Array(batch.subarray(at, at + Number(size)));
    at += Number(size) + 1;
    return { oid: oid!, type: TYPES[type!]!, content };
  });
};

const reachable = (repo: string, tips: ReadonlyArray<string>) =>
  new Set(
    git(repo, "rev-list", "--objects", ...tips)
      .split("\n")
      .filter(Boolean)
      .map((line) => line.slice(0, 40)),
  );

const setRefs = (sql: SqlClient, repo: string) =>
  Effect.gen(function* () {
    yield* sql.run(`DELETE FROM refs`);
    const refs = git(repo, "for-each-ref", "--format=%(refname) %(objectname)")
      .split("\n")
      .filter(Boolean)
      .map((line) => line.split(" ") as [string, string]);
    for (const [name, oid] of refs)
      yield* sql.run(`INSERT INTO refs (name, oid) VALUES (?, ?)`, name, oid);
    return refs.map(([, oid]) => oid);
  });

/** main (6 commits), feature (4 commits off main~2) with an annotated tag, large random files. */
const makeRepo = () => {
  const dir = mkdtempSync(join(tmpdir(), "alchemy-git-gc-"));
  git(dir, "init", "-q", "-b", "main");
  git(dir, "config", "user.email", "t@example.com");
  git(dir, "config", "user.name", "t");
  mkdirSync(join(dir, "src"));
  for (let i = 0; i < 6; i++) {
    for (let f = 0; f < 20; f++)
      writeFileSync(join(dir, "src", `f${f}.txt`), `main ${i} file ${f}\n`.repeat(50 + f));
    if (i === 2) writeFileSync(join(dir, "big-main.bin"), randomBytes(200_000));
    if (i === 5) writeFileSync(join(dir, "big-tip.bin"), randomBytes(150_000));
    git(dir, "add", "-A");
    git(dir, "commit", "-qm", `main ${i}`);
  }
  git(dir, "checkout", "-q", "-b", "feature", "main~2");
  for (let i = 0; i < 4; i++) {
    for (let f = 0; f < 10; f++)
      writeFileSync(join(dir, "src", `feature${f}.txt`), `feature ${i} ${f}\n`.repeat(80));
    if (i === 1) writeFileSync(join(dir, "big-feature.bin"), randomBytes(300_000));
    git(dir, "add", "-A");
    git(dir, "commit", "-qm", `feature ${i}`);
  }
  git(dir, "tag", "-a", "-m", "feature tag", "v-feature", "feature~1");
  git(dir, "checkout", "-q", "main");
  return dir;
};

/** A repository loaded the way pushes and compaction leave one, and GC's options for it. */
const setup = async (repoId = "repo1") => {
  const repo = makeRepo();
  const clock = { now: Date.UTC(2026, 0, 1) };
  const sql = makeTestSqlClient();
  const blobs = makeMemoryBlobStore(() => clock.now);
  const all = readAllObjects(repo);
  for (const object of all) {
    const zdata = new Uint8Array(deflateSync(object.content));
    if (zdata.length > 100_000) {
      // An oversize object: `{repoId}/objects/{oid}` in the blob store.
      const key = `${repoId}/objects/${object.oid}`;
      await run(blobs.put(key, zdata));
      await run(
        sql.run(
          `INSERT INTO objects (oid, type, size, zsize, location, r2_key) VALUES (?, ?, ?, ?, 'r2', ?)`,
          object.oid,
          object.type,
          object.content.length,
          zdata.length,
          key,
        ),
      );
    } else {
      await run(
        sql.run(
          `INSERT INTO objects (oid, type, size, zsize, location, zdata) VALUES (?, ?, ?, ?, 'row', ?)`,
          object.oid,
          object.type,
          object.content.length,
          zdata.length,
          zdata.buffer.slice(zdata.byteOffset, zdata.byteOffset + zdata.byteLength) as ArrayBuffer,
        ),
      );
    }
  }
  let gen = 1;
  for (const line of git(repo, "rev-list", "--all", "--parents").split("\n").reverse()) {
    const [oid, ...parents] = line.split(" ");
    const tree = git(repo, "rev-parse", `${oid}^{tree}`);
    await run(
      sql.run(
        `INSERT INTO commits (oid, tree, gen, commit_time) VALUES (?, ?, ?, 0)`,
        oid!,
        tree,
        gen++,
      ),
    );
    for (const [ord, parent] of parents.entries())
      await run(
        sql.run(
          `INSERT INTO commit_parents (oid, parent, ord) VALUES (?, ?, ?)`,
          oid!,
          parent,
          ord,
        ),
      );
  }
  await run(setRefs(sql, repo));
  // Blobs into packs: two compaction runs, so there are two packs.
  await run(runCompactJob({ repoId, sql, blobs: blobs, maxBytes: 3_000 }));
  await run(runCompactJob({ repoId, sql, blobs: blobs }));
  const store = makeObjectStore({ sql, blobs: blobs, repoId });
  const control = { forks: 0, staging: undefined as number | undefined };
  const options: GcJobOptions = {
    repoId,
    sql,
    blobs: blobs,
    forkCount: Effect.sync(() => control.forks),
    readContent: (oid) => store.readContent(oid as never),
    stagingSince: () => Effect.sync(() => control.staging),
    databaseSize: () => sql.db.serialize().length,
    // Every reading advances the clock, so a step's deadline ends it after one batch.
    now: () => clock.now++,
    repackMinDeadBytes: 1,
  };
  const presentOids = async () =>
    new Set((await run(sql.all<{ oid: string }>(`SELECT oid FROM objects`))).map((r) => r.oid));
  const assertIntact = async (tips: ReadonlyArray<string>) => {
    const keep = reachable(repo, tips);
    const byOid = new Map(all.map((object) => [object.oid, object.content]));
    for (const oid of keep) {
      const content = await run(store.readContent(oid as never));
      expect(Buffer.from(content).equals(Buffer.from(byOid.get(oid)!))).toBe(true);
    }
    return keep;
  };
  const cleanup = () => rmSync(repo, { recursive: true, force: true });
  return {
    repo,
    clock,
    sql,
    blobs,
    all,
    store,
    options,
    control,
    presentOids,
    assertIntact,
    cleanup,
  };
};

type Setup = Awaited<ReturnType<typeof setup>>;

/** One whole run, optionally doing something when it reaches a phase. */
const gcRun = async (
  s: Setup,
  graceMs: number,
  at?: { readonly phase: string; readonly then: () => Promise<void> },
): Promise<GcRunState> => {
  const state = await run(beginGcRun(s.options, { runId: "r", reason: "test", graceMs }));
  let fired = false;
  for (let i = 0; i < 10_000; i++) {
    if (at !== undefined && !fired && state.phase === at.phase) {
      fired = true;
      await at.then();
    }
    const outcome = await run(stepGc(s.options, state, s.clock.now + 1));
    if (outcome._tag === "finished") {
      expect(at === undefined || fired).toBe(true);
      return state;
    }
  }
  throw new Error("gc did not finish");
};

describe("garbage collection", { tags: ["unit", "local"] }, () => {
  test("bounds parallel pack lookups during fork repair and compaction", async () => {
    const sql = makeTestSqlClient();
    const store = makeMemoryBlobStore();
    const ids = Array.from({ length: 12 }, (_, index) => index.toString(16).padStart(40, "0"));
    for (const id of ids) {
      await run(
        sql.run(
          `INSERT INTO objects (oid, type, size, zsize, location, pack_id, pack_offset)
         VALUES (?, 3, 1, 1, 'pack', ?, 12)`,
          id,
          id,
        ),
      );
    }
    const own = ids[0]!;
    const inherited = ids[1]!;
    await run(store.put(packKeyOf("fork", own), new Uint8Array(1)));
    await run(store.put(packKeyOf("parent", inherited), new Uint8Array(1)));
    const requests: Array<string> = [];
    let active = 0;
    let peak = 0;
    const blobs = {
      ...store,
      head: (key: string) =>
        Effect.gen(function* () {
          requests.push(key);
          peak = Math.max(peak, ++active);
          yield* Effect.yieldNow;
          active--;
          return yield* store.head(key);
        }),
    };
    const options = { sql, blobs, repoId: "fork" };
    const repaired = await run(backfillForkPackKeys({ ...options, parentRepoId: "parent" }));
    expect(repaired).toEqual([inherited]);
    expect(requests).not.toContain(packKeyOf("parent", own));
    expect(peak).toBeGreaterThan(1);
    expect(peak).toBeLessThanOrEqual(6);
    peak = 0;
    requests.length = 0;
    expect((await run(runGeometricMergeJob(options))).packs).toBe(0);
    expect(requests).not.toContain(packKeyOf("fork", inherited));
    expect(peak).toBeGreaterThan(1);
    expect(peak).toBeLessThanOrEqual(6);
  });

  test("walks all parents of a commit without a graph row, even beyond 64 KiB", () => {
    const parents = Array.from({ length: 1500 }, (_, index) =>
      index.toString(16).padStart(40, "0"),
    );
    const content = new TextEncoder().encode(
      `${parents.map((oid) => `parent ${oid}`).join("\n")}\n\nparent ${"f".repeat(40)}`,
    );
    const children: string[] = [];
    childrenOfContent(1, content, children);
    expect(children).toEqual(parents);
  });

  test("deletes exactly the unreachable objects, rewrites packs, and frees R2 after the delay", async () => {
    const s = await setup();
    try {
      const packsBefore = [...s.blobs.objects.keys()].filter((key) => key.includes("/packs/"));
      expect(packsBefore.length).toBeGreaterThanOrEqual(2);
      git(s.repo, "update-ref", "refs/pull/1/head", "feature~3");
      git(s.repo, "branch", "-q", "-D", "feature");
      git(s.repo, "tag", "-d", "v-feature");
      git(s.repo, "reset", "-q", "--hard", "main~1");
      const tips = await run(setRefs(s.sql, s.repo));
      const state = await gcRun(s, 0);

      const keep = await s.assertIntact(tips);
      expect([...(await s.presentOids())].sort()).toEqual([...keep].sort());
      expect(state.stats.deletedObjects).toBe(s.all.length - keep.size);
      expect(state.stats.packsRewritten).toBeGreaterThanOrEqual(1);
      for (const row of await run(s.sql.all<{ oid: string }>(`SELECT oid FROM commits`)))
        expect(keep.has(row.oid)).toBe(true);

      // R2 bytes wait out the delay, and forks hold them.
      const featureBig = s.all.find((o) => o.content.length === 300_000)!;
      const bigKey = `repo1/objects/${featureBig.oid}`;
      expect(s.blobs.objects.has(bigKey)).toBe(true);
      for (const key of packsBefore) expect(s.blobs.objects.has(key)).toBe(true);
      s.control.forks = 1;
      s.clock.now += 2 * HOUR;
      let flushed = await run(flushPendingDeletes(s.options));
      expect(flushed.deleted).toBe(0);
      s.control.forks = 0;
      flushed = await run(flushPendingDeletes(s.options));
      expect(flushed.deleted).toBeGreaterThan(0);
      expect(await run(s.sql.all(`SELECT key FROM gc_pending_delete`))).toEqual([]);
      expect(s.blobs.objects.has(bigKey)).toBe(false);

      // R2 holds exactly the referenced packs, each a valid pack.
      const packIds = (
        await run(
          s.sql.all<{ pack_id: string }>(
            `SELECT DISTINCT pack_id FROM objects WHERE pack_id IS NOT NULL`,
          ),
        )
      )
        .map((row) => row.pack_id)
        .sort();
      const packKeys = [...s.blobs.objects.keys()].filter((key) => key.includes("/packs/"));
      expect(packKeys.map((key) => key.replace(/^.*pack-|\.pack$/g, "")).sort()).toEqual(packIds);
      const dir = mkdtempSync(join(tmpdir(), "alchemy-git-gc-pack-"));
      for (const key of packKeys) {
        const file = join(dir, key.replace(/\//g, "_"));
        writeFileSync(file, s.blobs.objects.get(key)!);
        execFileSync("git", ["index-pack", "--strict", file], {
          env: { ...process.env, GIT_DIR: dir },
        });
      }
      rmSync(dir, { recursive: true, force: true });
      await s.assertIntact(tips);

      const again = await gcRun(s, 0);
      expect(again.stats.deletedObjects).toBe(0);
      expect(again.stats.packsRewritten).toBe(0);
    } finally {
      s.cleanup();
    }
  });

  test("keeps an object until two runs the grace period apart found it unreachable", async () => {
    const s = await setup();
    try {
      git(s.repo, "branch", "-q", "-D", "feature");
      git(s.repo, "tag", "-d", "v-feature");
      const tips = await run(setRefs(s.sql, s.repo));
      const keep = reachable(s.repo, tips);
      const grace = 14 * 24 * HOUR;
      const first = await gcRun(s, grace);
      expect(first.stats.deletedObjects).toBe(0);
      expect(first.stats.deferred).toBe(s.all.length - keep.size);
      s.clock.now += 13 * 24 * HOUR;
      expect((await gcRun(s, grace)).stats.deletedObjects).toBe(0);
      s.clock.now += 2 * 24 * HOUR;
      expect((await gcRun(s, grace)).stats.deletedObjects).toBe(s.all.length - keep.size);
      await s.assertIntact(tips);
    } finally {
      s.cleanup();
    }
  });

  test("keeps history a ref is moved onto while the run sweeps", async () => {
    const s = await setup();
    try {
      const featureTip = git(s.repo, "rev-parse", "feature");
      git(s.repo, "branch", "-q", "-D", "feature");
      git(s.repo, "tag", "-d", "v-feature");
      await run(setRefs(s.sql, s.repo));
      await gcRun(s, 0, {
        phase: "sweep",
        then: () =>
          run(
            s.sql.run(`INSERT INTO refs (name, oid) VALUES ('refs/heads/revived', ?)`, featureTip),
          ),
      });
      git(s.repo, "branch", "revived", featureTip);
      await s.assertIntact(git(s.repo, "for-each-ref", "--format=%(objectname)").split("\n"));
    } finally {
      s.cleanup();
    }
  });

  test("keeps a candidate a push relies on; a push after its deletion sends it again", async () => {
    const s = await setup();
    try {
      git(s.repo, "branch", "-q", "-D", "feature");
      git(s.repo, "tag", "-d", "v-feature");
      const tips = await run(setRefs(s.sql, s.repo));
      const keep = reachable(s.repo, tips);
      const reused = s.all.find((o) => !keep.has(o.oid) && o.type === 3)!;
      await gcRun(s, 0, {
        phase: "sweep",
        then: async () => {
          // The connectivity check of a push whose trees point at `reused`.
          expect(await run(s.store.missingObjects([reused.oid as never], "push1"))).toEqual([]);
        },
      });
      expect((await s.presentOids()).has(reused.oid)).toBe(true);
      await gcRun(s, 0);
      expect((await s.presentOids()).has(reused.oid)).toBe(false);
      await run(
        s.store.insertStagedBatch("push2", [
          {
            oid: reused.oid as never,
            type: 3,
            size: reused.content.length,
            zdata: new Uint8Array(deflateSync(reused.content)),
          },
        ] as never),
      );
      expect((await s.presentOids()).has(reused.oid)).toBe(true);
    } finally {
      s.cleanup();
    }
  });

  test("waits for pushes that started before the candidate list was complete", async () => {
    const s = await setup();
    try {
      git(s.repo, "branch", "-q", "-D", "feature");
      await run(setRefs(s.sql, s.repo));
      s.control.staging = s.clock.now - 1;
      const state = await run(beginGcRun(s.options, { runId: "r", reason: "t", graceMs: 0 }));
      let waits = 0;
      for (let i = 0; i < 1000 && state.phase !== "sweep"; i++) {
        const outcome = await run(stepGc(s.options, state, s.clock.now + 1));
        if (outcome._tag === "continue" && outcome.delayMs === 1_000 && ++waits === 3)
          s.control.staging = undefined;
      }
      expect(waits).toBe(3);
      expect(state.phase).toBe("sweep");
      expect(state.stats.deletedObjects).toBe(0);
    } finally {
      s.cleanup();
    }
  });

  test("resumes after registry failure without losing a swept R2 key", async () => {
    const s = await setup();
    try {
      const oid = "a".repeat(40);
      const key = `repo1/objects/${oid}.1234`;
      await run(s.blobs.put(key, new Uint8Array(50)));
      await run(
        s.sql.run(
          `INSERT INTO objects(oid,type,size,zsize,location,r2_key) VALUES (?,3,50,50,'r2',?)`,
          oid,
          key,
        ),
      );
      const options = {
        ...s.options,
        now: () => s.clock.now,
        forkCount: Effect.fail(StoreError.make({ reason: "registry unavailable" })),
      };
      const state = await run(
        beginGcRun(options, { runId: "restart", reason: "test", graceMs: 0 }),
      );
      const deadline = s.clock.now + 5000;
      const exit = await Effect.runPromiseExit(stepGc(options, state, deadline));
      expect(exit._tag).toBe("Failure");
      expect((await s.presentOids()).has(oid)).toBe(false);
      const saved = await run(
        s.sql.first<{ value: string }>(`SELECT value FROM config WHERE key = 'gc_state'`),
      );
      const restored = JSON.parse(saved!.value) as GcRunState;
      expect(restored.phase).toBe("reconcile");
      expect((await run(stepGc(s.options, restored, deadline)))._tag).toBe("finished");
      await run(flushPendingDeletes(s.options));
      expect(s.blobs.objects.has(key)).toBe(true);
      s.clock.now += HOUR;
      await run(flushPendingDeletes(s.options));
      expect(s.blobs.objects.has(key)).toBe(false);
    } finally {
      s.cleanup();
    }
  });

  test("migrates pending deletes once and retries failed deletes in bounded batches", async () => {
    const sql = makeTestSqlClient();
    const blobs = makeMemoryBlobStore();
    const entries = Array.from({ length: 1001 }, (_, index) => ({
      key: `repo1/incoming/${index}.pack`,
      size: 1,
      after: 1,
      ref: { kind: "pack", packId: `wire-${index}` },
    }));
    await run(
      sql.run(
        `INSERT INTO config (key,value) VALUES ('gc_pending_delete',?)`,
        JSON.stringify(entries),
      ),
    );
    await run(initRepoSchema(sql));
    const options = { sql, blobs, now: () => 2, forkCount: Effect.succeed(0) };
    const failed = await Effect.runPromiseExit(
      flushPendingDeletes({
        ...options,
        blobs: {
          ...blobs,
          delete: () => Effect.fail(new BlobStoreError({ reason: "unavailable" })),
        },
      }),
    );
    expect(failed._tag).toBe("Failure");
    expect((await run(flushPendingDeletes(options))).deleted).toBe(1000);
    await run(initRepoSchema(sql));
    expect((await run(flushPendingDeletes(options))).deleted).toBe(1);
    expect((await run(flushPendingDeletes(options))).deleted).toBe(0);
  });

  test("queues unreferenced blobs older than a day, never LFS", async () => {
    const s = await setup();
    try {
      const put = (key: string) => run(s.blobs.put(key, new Uint8Array(100)));
      await put("repo1/packs/pack-deadbeef.pack");
      await put("repo1/incoming/01ABC.pack");
      // A scratch base a crashed ingest left beside its wire pack (DESIGN §22.16).
      await put(incomingScratchKey("repo1/incoming/01ABC.pack", 0));
      await put(`repo1/objects/${"e".repeat(40)}`);
      await put("repo1/lfs/abc");
      expect((await gcRun(s, 0)).stats.orphanBlobs).toBe(0);
      s.clock.now += 25 * HOUR;
      expect((await gcRun(s, 0)).stats.orphanBlobs).toBe(4);
      s.clock.now += 2 * HOUR;
      await run(flushPendingDeletes(s.options));
      expect(s.blobs.objects.has("repo1/packs/pack-deadbeef.pack")).toBe(false);
      expect(s.blobs.objects.has("repo1/incoming/01ABC.s0.pack")).toBe(false);
      expect(s.blobs.objects.has("repo1/lfs/abc")).toBe(true);
    } finally {
      s.cleanup();
    }
  });

  test("gives a fork's copy of a pack row its parent's pack key", async () => {
    const s = await setup("parent1");
    try {
      const chunks = Array.from(await run(Stream.runCollect(snapshotStream(s.sql, "parent1"))));
      const packRows = chunks
        .flatMap((chunk) => (chunk.table === "objects" ? chunk.rows : []))
        .filter((row) => row.location === "pack");
      expect(packRows.length).toBeGreaterThan(0);
      for (const row of packRows) expect(row.r2_key).toBe(`parent1/packs/pack-${row.pack_id}.pack`);
      // A fork's store reads them through the parent's key.
      const fork = makeTestSqlClient();
      for (const row of packRows)
        await run(
          fork.run(
            `INSERT INTO objects (oid, type, size, zsize, location, r2_key, pack_id, pack_offset)
             VALUES (?, ?, ?, ?, 'pack', ?, ?, ?)`,
            row.oid,
            row.type,
            row.size,
            row.zsize,
            row.r2_key,
            row.pack_id,
            row.pack_offset,
          ),
        );
      const forkStore = makeObjectStore({ sql: fork, blobs: s.blobs, repoId: "fork1" });
      const byOid = new Map(s.all.map((object) => [object.oid, object.content]));
      for (const row of packRows) {
        const content = await run(forkStore.readContent(row.oid as never));
        expect(Buffer.from(content).equals(Buffer.from(byOid.get(row.oid)!))).toBe(true);
      }
    } finally {
      s.cleanup();
    }
  });

  test("keeps what an oversize tree reaches in the mark when reading it fails", async () => {
    const s = await setup();
    try {
      git(s.repo, "branch", "-q", "-D", "feature");
      git(s.repo, "tag", "-d", "v-feature");
      const tips = await run(setRefs(s.sql, s.repo));
      // main's root tree, held in R2 like an oversize tree: the mark reads it asynchronously.
      const tree = git(s.repo, "rev-parse", "main^{tree}");
      const zdata = new Uint8Array(deflateSync(s.all.find((o) => o.oid === tree)!.content));
      await run(s.blobs.put(`repo1/objects/${tree}`, zdata));
      await run(
        s.sql.run(
          `UPDATE objects SET location = 'r2', zdata = NULL, r2_key = ? WHERE oid = ?`,
          `repo1/objects/${tree}`,
          tree,
        ),
      );
      let failures = 0;
      const options: GcJobOptions = {
        ...s.options,
        readContent: (oid) =>
          oid === tree && failures++ === 0
            ? Effect.fail(StoreError.make({ reason: "R2 unavailable" }))
            : s.options.readContent(oid),
      };
      // The alarm saves the state only after a step that succeeded.
      let saved = JSON.stringify(
        await run(beginGcRun(options, { runId: "r", reason: "t", graceMs: 0 })),
      );
      for (let i = 0; i < 10_000; i++) {
        const state = JSON.parse(saved) as GcRunState;
        const exit = await Effect.runPromiseExit(stepGc(options, state, s.clock.now + 1));
        if (exit._tag === "Failure") continue;
        saved = JSON.stringify(state);
        if (exit.value._tag === "finished") break;
      }
      await s.assertIntact(tips);
      expect(failures).toBeGreaterThanOrEqual(2);
    } finally {
      s.cleanup();
    }
  });

  test("keeps an object a long push deduplicated against before it became a candidate", async () => {
    const s = await setup();
    try {
      git(s.repo, "branch", "-q", "-D", "feature");
      git(s.repo, "tag", "-d", "v-feature");
      const keep = reachable(s.repo, await run(setRefs(s.sql, s.repo)));
      const reused = s.all.find(
        (o) => !keep.has(o.oid) && o.type === 3 && o.content.length < 50_000,
      )!;
      // A push older than the barrier's 30 minutes (so the barrier does not wait for it)
      // stages a pack carrying an object the repository already has: the row is reused.
      await run(
        s.sql.run(
          `INSERT INTO pushes (push_id, started_at, state) VALUES ('slow', ?, 'staging')`,
          s.clock.now,
        ),
      );
      await run(
        s.store.insertStagedBatch("slow", [
          {
            oid: reused.oid as never,
            type: 3 as never,
            size: reused.content.length,
            zdata: new Uint8Array(deflateSync(reused.content)),
          },
        ]),
      );
      await gcRun(s, HOUR);
      s.clock.now += 2 * HOUR;
      await gcRun(s, HOUR);
      expect((await s.presentOids()).has(reused.oid)).toBe(true);
      // Once the push is gone, the next run deletes it.
      await run(s.sql.run(`DELETE FROM pushes WHERE push_id = 'slow'`));
      await gcRun(s, HOUR);
      expect((await s.presentOids()).has(reused.oid)).toBe(false);
    } finally {
      s.cleanup();
    }
  });

  test("keeps what a recent unreachable object reaches, whatever its own first-seen time", async () => {
    const s = await setup();
    try {
      const featureTip = git(s.repo, "rev-parse", "feature");
      git(s.repo, "branch", "-q", "-D", "feature");
      git(s.repo, "tag", "-d", "v-feature");
      await run(setRefs(s.sql, s.repo));
      await gcRun(s, HOUR);
      // A push points at the old tip between runs: the tip leaves the candidate list, the
      // objects under it do not.
      expect(await run(s.store.missingObjects([featureTip as never], "p"))).toEqual([]);
      s.clock.now += 2 * HOUR;
      const second = await gcRun(s, HOUR);
      expect(second.stats.deletedObjects).toBeGreaterThan(0);
      await s.assertIntact([featureTip]);
    } finally {
      s.cleanup();
    }
  });

  test("reports a due candidate missing to a push while a sweep may be deleting its closure", async () => {
    const s = await setup();
    try {
      const featureTip = git(s.repo, "rev-parse", "feature");
      git(s.repo, "branch", "-q", "-D", "feature");
      git(s.repo, "tag", "-d", "v-feature");
      await run(setRefs(s.sql, s.repo));
      await gcRun(s, HOUR);
      s.clock.now += 2 * HOUR;
      await run(
        s.sql.run(
          `INSERT INTO config (key, value) VALUES (?, ?)`,
          GC_SWEEP_CUTOFF_KEY,
          String(s.clock.now - HOUR),
        ),
      );
      expect(await run(s.store.missingObjects([featureTip as never], "p"))).toEqual([featureTip]);
      await run(s.sql.run(`DELETE FROM config WHERE key = ?`, GC_SWEEP_CUTOFF_KEY));
      expect(await run(s.store.missingObjects([featureTip as never], "p"))).toEqual([]);
    } finally {
      s.cleanup();
    }
  });

  test("does not let a push rescue an object the sweep is partly through deleting", async () => {
    const s = await setup();
    try {
      const featureTip = git(s.repo, "rev-parse", "feature");
      const featureTree = git(s.repo, "rev-parse", "feature^{tree}");
      git(s.repo, "branch", "-q", "-D", "feature");
      git(s.repo, "tag", "-d", "v-feature");
      const keep = reachable(s.repo, await run(setRefs(s.sql, s.repo)));
      const child = git(s.repo, "ls-tree", featureTip)
        .split("\n")
        .map((line) => line.split(/\s+/)[2]!)
        .find((oid) => !keep.has(oid))!;
      await gcRun(s, HOUR);
      s.clock.now += 2 * HOUR;
      const byOid = new Map(s.all.map((object) => [object.oid, object]));
      await gcRun(s, HOUR, {
        phase: "sweep",
        then: async () => {
          // An earlier sweep batch deleted a blob under the feature tip's tree, not yet the tree.
          await run(
            s.sql.run(
              `INSERT OR REPLACE INTO config (key, value) VALUES (?, ?)`,
              GC_SWEEP_CUTOFF_KEY,
              String(s.clock.now - HOUR),
            ),
          );
          await run(s.sql.run(`DELETE FROM objects WHERE oid = ?`, child));
          await run(s.sql.run(`DELETE FROM gc_candidates WHERE oid = ?`, child));
          // A push carries the tip and its tree (the existing rows are reused), then aborts.
          await run(
            s.sql.run(
              `INSERT INTO pushes (push_id, started_at, state) VALUES ('p', ?, 'staging')`,
              s.clock.now,
            ),
          );
          await run(
            s.store.insertStagedBatch(
              "p",
              [featureTip, featureTree].map((oid) => {
                const object = byOid.get(oid)!;
                return {
                  oid: oid as never,
                  type: object.type as never,
                  size: object.content.length,
                  zdata: new Uint8Array(deflateSync(object.content)),
                };
              }),
            ),
          );
          await run(s.sql.run(`DELETE FROM objects WHERE staged_push = 'p'`));
          await run(s.sql.run(`DELETE FROM pushes WHERE push_id = 'p'`));
        },
      });
      // Whatever survives may be made reachable by a later push or ref write: the tip is
      // either missing or whole.
      const missing = await run(s.store.missingObjects([featureTip as never], "q"));
      if (missing.length === 0) await s.assertIntact([featureTip]);
    } finally {
      s.cleanup();
    }
  });

  test("keeps what a due candidate a push still staging holds reaches", async () => {
    const s = await setup();
    try {
      const featureTip = git(s.repo, "rev-parse", "feature");
      git(s.repo, "branch", "-q", "-D", "feature");
      git(s.repo, "tag", "-d", "v-feature");
      await run(setRefs(s.sql, s.repo));
      const start = s.clock.now;
      await gcRun(s, HOUR);
      // A REST write points at the old tip and is undone: the tip leaves the candidate list.
      s.clock.now = start + HOUR / 6;
      expect(await run(s.store.missingObjects([featureTip as never], "r"))).toEqual([]);
      // A push starts and crashes (its row stays until the staging GC reaps it, a day later).
      s.clock.now = start + HOUR / 3;
      await run(
        s.sql.run(
          `INSERT INTO pushes (push_id, started_at, state) VALUES ('crashed', ?, 'staging')`,
          s.clock.now,
        ),
      );
      s.clock.now = start + HOUR / 2;
      await gcRun(s, HOUR);
      s.clock.now = start + 2 * HOUR;
      await gcRun(s, HOUR);
      // A push or ref write could rely on the tip now: it must be whole.
      expect((await s.presentOids()).has(featureTip)).toBe(true);
      await s.assertIntact([featureTip]);
      // Once the push is reaped, the next run deletes it all.
      await run(s.sql.run(`DELETE FROM pushes WHERE push_id = 'crashed'`));
      s.clock.now += 2 * HOUR;
      await gcRun(s, HOUR);
      expect((await s.presentOids()).has(featureTip)).toBe(false);
    } finally {
      s.cleanup();
    }
  });

  test("does not let the queued delete of an earlier copy remove an oversize object written again", async () => {
    const s = await setup();
    try {
      const content = randomBytes(1_500_000);
      const oid = execFileSync("git", ["hash-object", "--stdin"], { input: content })
        .toString()
        .trim();
      const zdata = new Uint8Array(deflateSync(content));
      const key = `repo1/objects/${oid}`;
      // An earlier copy GC deleted: its row is gone, its key queued and due.
      await run(s.blobs.put(key, zdata));
      const queue = () =>
        run(
          s.sql.run(
            `INSERT INTO gc_pending_delete (key, due, size, oid) VALUES (?, ?, ?, ?)`,
            key,
            s.clock.now,
            zdata.length,
            oid,
          ),
        );
      await queue();
      // The push writes a key of its own, so the queued delete (whenever it lands, even after
      // a restart) cannot remove the new copy.
      await run(
        s.store.insertStagedBatch("p", [
          { oid: oid as never, type: 3 as never, size: content.length, zdata },
        ]),
      );
      const [row] = await run(
        s.sql.all<{ r2_key: string }>(`SELECT r2_key FROM objects WHERE oid = ?`, oid),
      );
      expect(row!.r2_key).not.toBe(key);
      expect((await run(flushPendingDeletes(s.options))).deleted).toBe(1);
      expect(s.blobs.objects.has(key)).toBe(false);
      expect(s.blobs.objects.has(row!.r2_key)).toBe(true);
      // A row of the older oid-only form keeps its key.
      await queue();
      await run(s.sql.run(`UPDATE objects SET r2_key = ? WHERE oid = ?`, key, oid));
      await run(s.blobs.put(key, zdata));
      expect((await run(flushPendingDeletes(s.options))).deleted).toBe(0);
      expect(s.blobs.objects.has(key)).toBe(true);
    } finally {
      s.cleanup();
    }
  });

  test("deletes packs a merge unreferenced through the queue: never under rows or forks", async () => {
    const s = await setup();
    try {
      const [pack] = await run(
        s.sql.all<{ pack_id: string }>(
          `SELECT DISTINCT pack_id FROM objects WHERE location = 'pack' LIMIT 1`,
        ),
      );
      const key = `repo1/packs/pack-${pack!.pack_id}.pack`;
      const queue = () =>
        run(
          s.sql.run(
            `INSERT INTO gc_pending_delete (key, due, size, pack_id) VALUES (?, ?, 1, ?)`,
            key,
            s.clock.now,
            pack!.pack_id,
          ),
        );
      await queue();
      let flushed = await run(flushPendingDeletes(s.options));
      expect(flushed.deleted).toBe(0);
      expect(s.blobs.objects.has(key)).toBe(true);
      // The merge's row flip.
      await queue();
      await run(
        s.sql.run(`UPDATE objects SET pack_id = 'merged' WHERE pack_id = ?`, pack!.pack_id),
      );
      s.control.forks = 1;
      flushed = await run(flushPendingDeletes(s.options));
      expect(flushed.deleted).toBe(0);
      s.control.forks = 0;
      flushed = await run(flushPendingDeletes(s.options));
      expect(flushed.deleted).toBe(1);
      expect(s.blobs.objects.has(key)).toBe(false);
    } finally {
      s.cleanup();
    }
  });

  test("repairs a fork made before fork pack rows named their parent's pack", async () => {
    const s = await setup("parent1");
    try {
      const packRows = await run(
        s.sql.all<{
          oid: string;
          type: number;
          size: number;
          zsize: number;
          pack_id: string;
          pack_offset: number;
        }>(`SELECT * FROM objects WHERE location = 'pack'`),
      );
      expect(packRows.length).toBeGreaterThan(0);
      const fork = makeTestSqlClient();
      // What the snapshot copied before the fix: the pack id, no key.
      for (const row of packRows)
        await run(
          fork.run(
            `INSERT INTO objects (oid, type, size, zsize, location, pack_id, pack_offset)
             VALUES (?, ?, ?, ?, 'pack', ?, ?)`,
            row.oid,
            row.type,
            row.size,
            row.zsize,
            row.pack_id,
            row.pack_offset,
          ),
        );
      const forkStore = makeObjectStore({ sql: fork, blobs: s.blobs, repoId: "fork1" });
      const broken = await Effect.runPromiseExit(forkStore.readContent(packRows[0]!.oid as never));
      expect(broken._tag).toBe("Failure");
      const repair = () =>
        run(
          backfillForkPackKeys({
            sql: fork,
            blobs: s.blobs,
            repoId: "fork1",
            parentRepoId: "parent1",
          }),
        );
      expect((await repair()).length).toBe(new Set(packRows.map((row) => row.pack_id)).size);
      const byOid = new Map(s.all.map((object) => [object.oid, object.content]));
      for (const row of packRows) {
        const content = await run(forkStore.readContent(row.oid as never));
        expect(Buffer.from(content).equals(Buffer.from(byOid.get(row.oid)!))).toBe(true);
      }
      expect(await repair()).toEqual([]);
    } finally {
      s.cleanup();
    }
  });
});

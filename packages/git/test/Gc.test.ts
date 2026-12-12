import { Database } from "bun:sqlite";
import { describe, expect, it } from "bun:test";
import { execFileSync, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { deflateSync } from "node:zlib";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import { BlobStoreError, type BlobStoreShape } from "../src/BlobStore.ts";
import { runCompactJob } from "../src/Jobs/Compact.ts";
import { backfillForkPackKeys, snapshotStream } from "../src/Jobs/Fork.ts";
import {
  beginGcRun,
  flushPendingDeletes,
  GC_SWEEP_CUTOFF_KEY,
  pendingPackDeletes,
  stepGc,
  type GcJobOptions,
  type GcRunState,
  type PendingDelete,
} from "../src/Jobs/Gc.ts";
import { StoreError } from "../src/Protocol/Store.ts";
import { makeObjectStore } from "../src/Store/ObjectStore.ts";
import { initRepoSchema, makeSqlClient, type SqlClient } from "../src/Store/Sql.ts";

/**
 * Garbage collection against a real repository's objects: a Repo DO
 * stand-in (its synchronous SQLite surface over bun:sqlite, an in-memory
 * blob store) filled the way pushes and compaction leave a repository.
 */

const gitAvailable = spawnSync("git", ["--version"]).status === 0;
const HOUR = 60 * 60 * 1000;
const run = <A, E>(effect: Effect.Effect<A, E, any>): Promise<A> =>
  Effect.runPromise(effect as Effect.Effect<A, E, never>);

const git = (cwd: string, ...args: Array<string>) =>
  execFileSync("git", ["-C", cwd, ...args], {
    maxBuffer: 1 << 30,
    env: {
      ...process.env,
      GIT_AUTHOR_DATE: "2026-01-01T00:00:00Z",
      GIT_COMMITTER_DATE: "2026-01-01T00:00:00Z",
    },
  })
    .toString()
    .trim();

// ── the DO stand-in ────────────────────────────────────────────────────────

const makeSql = (): SqlClient => {
  const db = new Database(":memory:");
  const bind = (value: unknown) => (value instanceof ArrayBuffer ? new Uint8Array(value) : value);
  const raw = {
    exec: (query: string, ...bindings: Array<unknown>) => {
      const rows = db
        .query(query)
        .all(...(bindings.map(bind) as Array<never>))
        .map((row) => {
          const out = { ...(row as Record<string, unknown>) };
          for (const [key, value] of Object.entries(out))
            if (value instanceof Uint8Array)
              out[key] = value.buffer.slice(value.byteOffset, value.byteOffset + value.byteLength);
          return out;
        });
      const rowsWritten = (db.query("SELECT changes() AS c").get() as { c: number }).c;
      return { toArray: () => rows, one: () => rows[0], rowsWritten, rowsRead: rows.length };
    },
    get databaseSize() {
      return (db.query("PRAGMA page_count").get() as { page_count: number }).page_count * 4096;
    },
  };
  let depth = 0;
  const transactionSync = <A>(body: () => A): A => {
    const name = `sp${depth++}`;
    db.run(`SAVEPOINT ${name}`);
    try {
      const out = body();
      db.run(`RELEASE ${name}`);
      return out;
    } catch (error) {
      db.run(`ROLLBACK TO ${name}`);
      db.run(`RELEASE ${name}`);
      throw error;
    } finally {
      depth--;
    }
  };
  return makeSqlClient({
    storage: { sql: { raw } },
    raw: { storage: { transactionSync } },
  } as never);
};

const makeBlobs = (clock: { now: number }) => {
  const store = new Map<string, { bytes: Uint8Array; uploaded: number }>();
  const body = (bytes: Uint8Array) => ({
    size: bytes.length,
    bytes: Effect.succeed(bytes),
    stream: Stream.succeed(bytes),
  });
  const blobs = {
    get: (key: string, range?: { offset: number; length: number }) =>
      Effect.sync(() => {
        const hit = store.get(key);
        if (hit === undefined) return null;
        return body(
          range === undefined
            ? hit.bytes
            : hit.bytes.slice(range.offset, range.offset + range.length),
        );
      }),
    put: (
      key: string,
      input: Uint8Array | Stream.Stream<Uint8Array, BlobStoreError>,
      options?: { contentLength?: number },
    ) =>
      Effect.gen(function* () {
        const parts =
          input instanceof Uint8Array ? [input] : Array.from(yield* Stream.runCollect(input));
        const bytes = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
        let at = 0;
        for (const part of parts) {
          bytes.set(part, at);
          at += part.length;
        }
        if (options?.contentLength !== undefined && options.contentLength !== bytes.length)
          return yield* new BlobStoreError({ reason: `put ${key}: length mismatch` });
        store.set(key, { bytes, uploaded: clock.now });
      }),
    head: (key: string) =>
      Effect.sync(() => {
        const hit = store.get(key);
        return hit === undefined ? null : { key, size: hit.bytes.length, uploaded: hit.uploaded };
      }),
    delete: (keys: string | ReadonlyArray<string>) =>
      Effect.sync(() => {
        for (const key of typeof keys === "string" ? [keys] : keys) store.delete(key);
      }),
    list: (prefix: string) =>
      Stream.fromIterable(
        [...store.entries()]
          .filter(([key]) => key.startsWith(prefix))
          .map(([key, value]) => ({ key, size: value.bytes.length, uploaded: value.uploaded })),
      ),
  } as unknown as BlobStoreShape;
  return { blobs, store };
};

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
  const sql = makeSql();
  const blobs = makeBlobs(clock);
  await run(initRepoSchema(sql));
  const all = readAllObjects(repo);
  for (const object of all) {
    const zdata = new Uint8Array(deflateSync(object.content));
    if (zdata.length > 100_000) {
      // An oversize object: `{repoId}/objects/{oid}` in the blob store.
      const key = `${repoId}/objects/${object.oid}`;
      await run(blobs.blobs.put(key, zdata));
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
  await run(runCompactJob({ repoId, sql, blobs: blobs.blobs, maxBytes: 3_000 }));
  await run(runCompactJob({ repoId, sql, blobs: blobs.blobs }));
  const store = makeObjectStore({ sql, blobs: blobs.blobs, repoId });
  const control = { forks: 0, staging: undefined as number | undefined };
  const options: GcJobOptions = {
    repoId,
    sql,
    blobs: blobs.blobs,
    forkCount: Effect.sync(() => control.forks),
    readContent: (oid) => store.readContent(oid as never),
    stagingSince: () => Effect.sync(() => control.staging),
    databaseSize: () => sql.raw.databaseSize,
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
  pending: Array<PendingDelete> = [],
  at?: { readonly phase: string; readonly then: () => Promise<void> },
): Promise<GcRunState> => {
  const state = await run(beginGcRun(s.options, { runId: "r", reason: "test", graceMs }));
  let fired = false;
  for (let i = 0; i < 10_000; i++) {
    if (at !== undefined && !fired && state.phase === at.phase) {
      fired = true;
      await at.then();
    }
    const outcome = await run(stepGc(s.options, state, pending, s.clock.now + 1));
    if (outcome._tag === "finished") {
      expect(at === undefined || fired).toBe(true);
      return state;
    }
  }
  throw new Error("gc did not finish");
};

describe.skipIf(!gitAvailable)("garbage collection", () => {
  it("deletes exactly the unreachable objects, rewrites packs, and frees R2 after the delay", async () => {
    const s = await setup();
    try {
      const packsBefore = [...s.blobs.store.keys()].filter((key) => key.includes("/packs/"));
      expect(packsBefore.length).toBeGreaterThanOrEqual(2);
      git(s.repo, "update-ref", "refs/pull/1/head", "feature~3");
      git(s.repo, "branch", "-q", "-D", "feature");
      git(s.repo, "tag", "-d", "v-feature");
      git(s.repo, "reset", "-q", "--hard", "main~1");
      const tips = await run(setRefs(s.sql, s.repo));
      const pending: Array<PendingDelete> = [];
      const state = await gcRun(s, 0, pending);

      const keep = await s.assertIntact(tips);
      expect([...(await s.presentOids())].sort()).toEqual([...keep].sort());
      expect(state.stats.deletedObjects).toBe(s.all.length - keep.size);
      expect(state.stats.packsRewritten).toBeGreaterThanOrEqual(1);
      for (const row of await run(s.sql.all<{ oid: string }>(`SELECT oid FROM commits`)))
        expect(keep.has(row.oid)).toBe(true);

      // R2 bytes wait out the delay, and forks hold them.
      const featureBig = s.all.find((o) => o.content.length === 300_000)!;
      const bigKey = `repo1/objects/${featureBig.oid}`;
      expect(s.blobs.store.has(bigKey)).toBe(true);
      for (const key of packsBefore) expect(s.blobs.store.has(key)).toBe(true);
      s.control.forks = 1;
      s.clock.now += 2 * HOUR;
      let flushed = await run(flushPendingDeletes(s.options, pending));
      expect(flushed.deleted).toBe(0);
      s.control.forks = 0;
      flushed = await run(flushPendingDeletes(s.options, flushed.kept));
      expect(flushed.kept).toEqual([]);
      expect(s.blobs.store.has(bigKey)).toBe(false);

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
      const packKeys = [...s.blobs.store.keys()].filter((key) => key.includes("/packs/"));
      expect(packKeys.map((key) => key.replace(/^.*pack-|\.pack$/g, "")).sort()).toEqual(packIds);
      const dir = mkdtempSync(join(tmpdir(), "alchemy-git-gc-pack-"));
      for (const key of packKeys) {
        const file = join(dir, key.replace(/\//g, "_"));
        writeFileSync(file, s.blobs.store.get(key)!.bytes);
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

  it("keeps an object until two runs the grace period apart found it unreachable", async () => {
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

  it("keeps history a ref is moved onto while the run sweeps", async () => {
    const s = await setup();
    try {
      const featureTip = git(s.repo, "rev-parse", "feature");
      git(s.repo, "branch", "-q", "-D", "feature");
      git(s.repo, "tag", "-d", "v-feature");
      await run(setRefs(s.sql, s.repo));
      await gcRun(s, 0, [], {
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

  it("keeps a candidate a push relies on; a push after its deletion sends it again", async () => {
    const s = await setup();
    try {
      git(s.repo, "branch", "-q", "-D", "feature");
      git(s.repo, "tag", "-d", "v-feature");
      const tips = await run(setRefs(s.sql, s.repo));
      const keep = reachable(s.repo, tips);
      const reused = s.all.find((o) => !keep.has(o.oid) && o.type === 3)!;
      await gcRun(s, 0, [], {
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

  it("waits for pushes that started before the candidate list was complete", async () => {
    const s = await setup();
    try {
      git(s.repo, "branch", "-q", "-D", "feature");
      await run(setRefs(s.sql, s.repo));
      s.control.staging = s.clock.now - 1;
      const state = await run(beginGcRun(s.options, { runId: "r", reason: "t", graceMs: 0 }));
      let waits = 0;
      for (let i = 0; i < 1000 && state.phase !== "sweep"; i++) {
        const outcome = await run(stepGc(s.options, state, [], s.clock.now + 1));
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

  it("queues unreferenced blobs older than a day, never LFS", async () => {
    const s = await setup();
    try {
      const put = (key: string) => run(s.blobs.blobs.put(key, new Uint8Array(100)));
      await put("repo1/packs/pack-deadbeef.pack");
      await put("repo1/incoming/01ABC.pack");
      await put(`repo1/objects/${"e".repeat(40)}`);
      await put("repo1/lfs/abc");
      expect((await gcRun(s, 0)).stats.orphanBlobs).toBe(0);
      s.clock.now += 25 * HOUR;
      const pending: Array<PendingDelete> = [];
      expect((await gcRun(s, 0, pending)).stats.orphanBlobs).toBe(3);
      s.clock.now += 2 * HOUR;
      await run(flushPendingDeletes(s.options, pending));
      expect(s.blobs.store.has("repo1/packs/pack-deadbeef.pack")).toBe(false);
      expect(s.blobs.store.has("repo1/lfs/abc")).toBe(true);
    } finally {
      s.cleanup();
    }
  });

  it("gives a fork's copy of a pack row its parent's pack key", async () => {
    const s = await setup("parent1");
    try {
      const chunks = Array.from(await run(Stream.runCollect(snapshotStream(s.sql, "parent1"))));
      const packRows = chunks
        .flatMap((chunk) => (chunk.table === "objects" ? chunk.rows : []))
        .filter((row) => row.location === "pack");
      expect(packRows.length).toBeGreaterThan(0);
      for (const row of packRows) expect(row.r2_key).toBe(`parent1/packs/pack-${row.pack_id}.pack`);
      // A fork's store reads them through the parent's key.
      const fork = makeSql();
      await run(initRepoSchema(fork));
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
      const forkStore = makeObjectStore({ sql: fork, blobs: s.blobs.blobs, repoId: "fork1" });
      const byOid = new Map(s.all.map((object) => [object.oid, object.content]));
      for (const row of packRows) {
        const content = await run(forkStore.readContent(row.oid as never));
        expect(Buffer.from(content).equals(Buffer.from(byOid.get(row.oid)!))).toBe(true);
      }
    } finally {
      s.cleanup();
    }
  });

  it("keeps what an oversize tree reaches in the mark when reading it fails", async () => {
    const s = await setup();
    try {
      git(s.repo, "branch", "-q", "-D", "feature");
      git(s.repo, "tag", "-d", "v-feature");
      const tips = await run(setRefs(s.sql, s.repo));
      // main's root tree, held in R2 like an oversize tree: the mark reads it asynchronously.
      const tree = git(s.repo, "rev-parse", "main^{tree}");
      const zdata = new Uint8Array(deflateSync(s.all.find((o) => o.oid === tree)!.content));
      await run(s.blobs.blobs.put(`repo1/objects/${tree}`, zdata));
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
        const exit = await Effect.runPromiseExit(stepGc(options, state, [], s.clock.now + 1));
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

  it("keeps an object a long push deduplicated against before it became a candidate", async () => {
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

  it("keeps what a recent unreachable object reaches, whatever its own first-seen time", async () => {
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

  it("reports a due candidate missing to a push while a sweep may be deleting its closure", async () => {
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

  it("fences a push writing an oversize object's key again against its queued delete", async () => {
    const s = await setup();
    try {
      const content = randomBytes(1_500_000);
      const oid = execFileSync("git", ["hash-object", "--stdin"], { input: content })
        .toString()
        .trim();
      const zdata = new Uint8Array(deflateSync(content));
      const key = `repo1/objects/${oid}`;
      // An earlier copy GC deleted: its row is gone, its key queued and due.
      await run(s.blobs.blobs.put(key, zdata));
      const pending: Array<PendingDelete> = [
        { key, after: s.clock.now - 1, size: zdata.length, ref: { kind: "object", oid } },
      ];
      let release!: () => void;
      let started!: () => void;
      const gate = new Promise<void>((resolve) => (release = resolve));
      const putStarted = new Promise<void>((resolve) => (started = resolve));
      const gated: BlobStoreShape = {
        ...s.blobs.blobs,
        put: (k, input, options) =>
          Effect.gen(function* () {
            yield* s.blobs.blobs.put(k, input, options);
            started();
            yield* Effect.promise(() => gate);
          }),
      };
      const store = makeObjectStore({ sql: s.sql, blobs: gated, repoId: "repo1" });
      const staging = run(
        store.insertStagedBatch("p", [
          { oid: oid as never, type: 3 as never, size: content.length, zdata },
        ]),
      );
      await putStarted;
      const flushed = await run(flushPendingDeletes(s.options, pending));
      expect(flushed.deleted).toBe(0);
      expect(flushed.kept.length).toBe(1);
      release();
      await staging;
      expect(s.blobs.store.has(key)).toBe(true);
      // At the next flush the row protects it.
      expect((await run(flushPendingDeletes(s.options, flushed.kept))).deleted).toBe(0);
      expect(s.blobs.store.has(key)).toBe(true);
    } finally {
      s.cleanup();
    }
  });

  it("deletes packs a merge unreferenced through the queue: never under rows or forks", async () => {
    const s = await setup();
    try {
      const [pack] = await run(
        s.sql.all<{ pack_id: string }>(
          `SELECT DISTINCT pack_id FROM objects WHERE location = 'pack' LIMIT 1`,
        ),
      );
      const key = `repo1/packs/pack-${pack!.pack_id}.pack`;
      const pending = pendingPackDeletes("repo1", [{ key, size: 1 }], s.clock.now - 1);
      expect(pending[0]!.ref).toEqual({ kind: "pack", packId: pack!.pack_id });
      expect(
        pendingPackDeletes("repo1", [{ key: "repo1/incoming/01XYZ.pack", size: 1 }], 0)[0]!.ref,
      ).toEqual({ kind: "pack", packId: "wire-01XYZ" });
      let flushed = await run(flushPendingDeletes(s.options, pending));
      expect(flushed.deleted).toBe(0);
      expect(s.blobs.store.has(key)).toBe(true);
      // The merge's row flip.
      await run(
        s.sql.run(`UPDATE objects SET pack_id = 'merged' WHERE pack_id = ?`, pack!.pack_id),
      );
      s.control.forks = 1;
      flushed = await run(flushPendingDeletes(s.options, pending));
      expect(flushed.deleted).toBe(0);
      s.control.forks = 0;
      flushed = await run(flushPendingDeletes(s.options, flushed.kept));
      expect(flushed.deleted).toBe(1);
      expect(s.blobs.store.has(key)).toBe(false);
    } finally {
      s.cleanup();
    }
  });

  it("repairs a fork made before fork pack rows named their parent's pack", async () => {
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
      const fork = makeSql();
      await run(initRepoSchema(fork));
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
      const forkStore = makeObjectStore({ sql: fork, blobs: s.blobs.blobs, repoId: "fork1" });
      const broken = await Effect.runPromiseExit(forkStore.readContent(packRows[0]!.oid as never));
      expect(broken._tag).toBe("Failure");
      const repair = () =>
        run(
          backfillForkPackKeys({
            sql: fork,
            blobs: s.blobs.blobs,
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

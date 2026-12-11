import { BlobStore } from "@alchemy.run/git/BlobStore";
import { Hasher, HasherInline } from "@alchemy.run/git/Hasher/Hasher";
import { encodeTypeSize, hashObject, makeSha1 } from "@alchemy.run/git/Protocol/ObjectCodec";
import { packHeader } from "@alchemy.run/git/Protocol/PackWriter";
import * as Zlib from "@alchemy.run/git/Protocol/Zlib";
import { ingestPackFrom, ingestStoreOf, PUMP_AHEAD_BYTES } from "@alchemy.run/git/RepoObject";
import { EntryIndex, LocWire, OidMap } from "@alchemy.run/git/Store/IngestIndex";
import { makeObjectStore } from "@alchemy.run/git/Store/ObjectStore";
import { sliceRandomAccess } from "@alchemy.run/git/Store/PackSource";
import { makeStreamingSource } from "@alchemy.run/git/Store/StreamingSource";
import { describe, expect, test } from "@alchemy.run/test";
/**
 * Bounded-memory push ingest (DESIGN §22.16): the compact per-entry index,
 * cross-chunk deltas resolved from ranged reads of the completed spill, a
 * blob too large to hold hashed as it streams, and runs of entries as large
 * as a chunk walked without waiting for a boundary the producer will not
 * read up to.
 */
import * as BunServices from "@effect/platform-bun/BunServices";
import { RuntimeContext } from "alchemy/RuntimeContext";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import { concat } from "./harness/pack.ts";
import { makeMemoryBlobStore, makeTestSqlClient } from "./harness/store.ts";

const oidOf = (i: number) => i.toString(16).padStart(40, "0");

describe("IngestIndex", { tags: ["unit", "local"] }, () => {
  test("OidMap stores, finds and lists oids across growth", () => {
    const map = new OidMap();
    for (let i = 0; i < 5000; i++) map.set(oidOf(i * 7919), i);
    expect(map.size).toBe(5000);
    expect(map.get(oidOf(7919 * 1234))).toBe(1234);
    expect(map.has(oidOf(1))).toBe(false);
    map.set(oidOf(0), 99);
    expect(map.get(oidOf(0))).toBe(0);
    expect(Array.from(map.oids()).length).toBe(5000);
  });

  test("EntryIndex finds entries by header offset and by oid", () => {
    const index = new EntryIndex();
    for (let i = 0; i < 3000; i++) {
      const at = index.add(12 + i * 100, 14 + i * 100, 50);
      if (i % 2 === 0) index.identify(at, oidOf(i), 3);
    }
    index.locate(10, LocWire);
    expect(index.atOffset(12 + 10 * 100)).toBe(10);
    expect(index.atOffset(13)).toBe(-1);
    expect(index.withOid(oidOf(2998))).toBe(2998);
    expect(index.withOid(oidOf(1))).toBe(-1);
    expect(index.oid(2998)).toBe(oidOf(2998));
    expect(index.loc[10]).toBe(LocWire);
  });
});

/** Pushes `pack` behind a fake command section through the spilled pipeline. */
const ingestSpilled = (pack: Uint8Array, options?: { readonly partBytes?: number }) =>
  Effect.gen(function* () {
    const head = new Uint8Array(137).fill(0x20);
    const body = concat([head, pack]);
    const blobs = yield* BlobStore;
    const feeder = makeStreamingSource({ retainBytes: 8 << 20, backpressureBytes: 2 << 20 });
    const sql = makeTestSqlClient();
    const store = makeObjectStore({ sql, blobs, repoId: "R" });
    const hasher = yield* Hasher;
    const ingest = yield* Effect.forkChild(
      Effect.result(
        ingestPackFrom(sliceRandomAccess(feeder.source, head.length), {
          store: ingestStoreOf(store),
          pushId: "p",
          hasher,
          partBytes: options?.partBytes,
          spill: {
            body: feeder.source,
            feeder,
            packStart: head.length,
            blobs,
            key: "R/incoming/X.pack",
            packId: "wire-X",
            repoId: "R",
            threshold: 0,
          },
        }),
      ),
    );
    for (let at = 0; at < body.length; at += 65536)
      yield* feeder.push(body.subarray(at, at + 65536));
    feeder.end();
    const r = yield* Fiber.join(ingest).pipe(Effect.timeout("60 seconds"));
    if (r._tag === "Failure") throw new Error(r.failure.reason);
    const rows = yield* sql.all<{ oid: string; location: string }>(
      `SELECT oid, location FROM objects WHERE staged_push = 'p' ORDER BY oid`,
    );
    return { result: r.success, rows, blobs };
  });

const withBlobs = <A, E>(effect: Effect.Effect<A, E, BlobStore | Hasher | RuntimeContext>) => {
  const blobs = makeMemoryBlobStore();
  return effect.pipe(
    Effect.provide(Layer.provideMerge(HasherInline, Layer.succeed(BlobStore, blobs))),
    Effect.provide(RuntimeContext.phantom),
    Effect.map((a) => ({ a, blobs })),
  );
};

describe("bounded-memory push ingest (DESIGN §22.16)", { tags: ["unit", "local"] }, () => {
  test("a spilled ofs-delta pack in 64-byte parts: deltas resolve from ranged reads, scratch is deleted", async () => {
    const { a, blobs } = await Effect.runPromise(
      withBlobs(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const dir = path.join(import.meta.dirname, "fixtures", "packs");
          const pack = yield* fs.readFile(path.join(dir, "ofs-delta.pack"));
          const manifest = JSON.parse(
            yield* fs.readFileString(path.join(dir, "manifest.json")),
          ) as {
            packs: Record<string, { oids: ReadonlyArray<string> }>;
          };
          const out = yield* ingestSpilled(pack, { partBytes: 64 });
          return { out, expected: [...manifest.packs["ofs-delta"]!.oids].sort() };
        }).pipe(Effect.provide(BunServices.layer)),
      ),
    );
    expect(a.out.rows.map((r) => r.oid)).toEqual(a.expected);
    expect(a.out.result.phases.unresolved).toBeGreaterThan(0);
    expect(a.out.result.phases.rangeReads).toBeGreaterThan(0);
    expect(blobs.gets.some((g) => g.key === "R/incoming/X.pack" && g.offset !== undefined)).toBe(
      true,
    );
    expect([...blobs.objects.keys()].some((key) => /\.s\d+$/.test(key))).toBe(false);
  });

  test("runs of chunk-sized blobs past the read-ahead window and a blob too large to hold all stage", async () => {
    const blob = (bytes: number) => {
      const content = new Uint8Array(bytes);
      for (let at = 0; at < bytes; at += 65536) {
        crypto.getRandomValues(content.subarray(at, Math.min(bytes, at + 65536)));
      }
      return content;
    };
    // Incompressible blobs about as large as a 1 MiB hash chunk leave whole
    // chunks without an entry boundary; together they outrun the producer's
    // read-ahead. The last is larger than STREAM_ENTRY_BYTES.
    const contents = [
      ...Array.from({ length: Math.ceil(PUMP_AHEAD_BYTES / (900 * 1024)) + 3 }, () =>
        blob(900 * 1024),
      ),
      blob(5 * 1024 * 1024 + 17),
    ];
    const { a } = await Effect.runPromise(
      withBlobs(
        Effect.gen(function* () {
          const pieces: Array<Uint8Array> = [packHeader(contents.length)];
          for (const content of contents) {
            pieces.push(encodeTypeSize(3, content.length), yield* Zlib.deflate(content));
          }
          const body = concat(pieces);
          const sha = makeSha1();
          sha.update(body);
          const pack = concat([body, sha.digest()]);
          const expected: Array<string> = [];
          for (const content of contents) expected.push(yield* hashObject(3, content));
          return { out: yield* ingestSpilled(pack), expected: expected.sort() };
        }),
      ),
    );
    expect(a.out.rows.map((r) => r.oid)).toEqual(a.expected);
    expect(a.out.rows.every((r) => r.location === "pack")).toBe(true);
  });
});

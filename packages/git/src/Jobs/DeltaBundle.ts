import { deflateSync, inflateSync } from "node:zlib";
import { RuntimeContext } from "alchemy/RuntimeContext";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
/**
 * The delta-compressed clone bundle (DESIGN §22.19).
 *
 * Objects are stored undeltified — one zlib stream each — so a bundle cut
 * by concatenating them (`Bundle.ts`) was about four times the size of the
 * same history packed by git (147.5 MiB against 38 MiB for a 26k-object
 * repository), and every clone paid for that in transfer and in the
 * client's hashing. This builder writes the bundle as git would: objects
 * sorted by type, file name and size (git's `pack-objects` order, which
 * puts versions of one file next to each other), each tried as a delta
 * against the {@link WINDOW} objects before it, kept as an `OFS_DELTA`
 * entry when that is smaller than its stored form, otherwise copied
 * verbatim.
 *
 * It runs in a stateless Worker invocation (the internal bundle route),
 * never in the Repo Durable Object: the DO plans the cut (refs, closure,
 * coordinates) and the Worker reads, deltifies and writes. Row-resident
 * bytes come over one batched RPC; packed bytes are ranged reads of the
 * blob store, coalesced. Memory is bounded: one chunk of stored bytes
 * ({@link CHUNK_BYTES}), the window, and one upload part.
 */
import {
  BlobStoreError,
  type BlobMultipart,
  type BlobStoreShape,
  type UploadedPart,
} from "../BlobStore.ts";
import { encodeDelta, makeDeltaIndex, type DeltaIndex } from "../Protocol/DeltaEncode.ts";
import { encodeTypeSize, makeSha1, type PackEntryType } from "../Protocol/ObjectCodec.ts";
import { sidebandFramedLength, sidebandRechunk } from "../Protocol/Sideband.ts";
import { StoreError } from "../Protocol/Store.ts";
import { bundleSidebandKey } from "../Store/Keys.ts";
import { encodeBundleMembers, type BundleInfo, type BundleRef } from "./Bundle.ts";

/** The internal route the Repo DO calls (through the self binding) to build a bundle. */
export const BUNDLE_ROUTE = "/_alchemy/git/bundle";

/** One object of the cut, with where its stored bytes are. */
export interface BundlePlanEntry {
  readonly oid: string;
  readonly type: number;
  readonly size: number;
  readonly zsize: number;
  /** "row" (DO SQLite), "pack" (`key` at `offset`) or "r2" (`key`, whole object). */
  readonly location: string;
  readonly key?: string | undefined;
  readonly offset?: number | undefined;
  /** The tree-entry name the object was first reached under (delta grouping). */
  readonly name?: string | undefined;
}

export interface BundlePlan {
  readonly repoId: string;
  readonly key: string;
  readonly refsHash: string;
  readonly refs: ReadonlyArray<BundleRef>;
  readonly entries: ReadonlyArray<BundlePlanEntry>;
}

export interface DeltaBundleDeps {
  readonly blobs: BlobStoreShape;
  /** Stored zdata of row-resident objects, by oid. */
  readonly readRows: (
    oids: ReadonlyArray<string>,
  ) => Effect.Effect<ReadonlyMap<string, Uint8Array>, StoreError, RuntimeContext>;
}

/** Objects tried as a delta base for each object (git's default window). */
const WINDOW = 10;
/** git's default `pack.depth`: a deeper chain is cut by storing the object whole. */
const MAX_DEPTH = 50;
/** Objects larger than this are copied whole and never used as a base. */
const MAX_DELTA_OBJECT = 2 * 1024 * 1024;
/** Raw bytes the window may hold (it shares the isolate with the Repo DO). */
const WINDOW_BYTES = 16 * 1024 * 1024;
/** Stored bytes read per step. */
const CHUNK_BYTES = 8 * 1024 * 1024;
/** Upload part size: R2 wants equal parts (all but the last) of at least 5 MiB. */
const PART_BYTES = 5 * 1024 * 1024;
/** Ranged reads merge across gaps up to this size. */
const COALESCE_GAP = 64 * 1024;
const MAX_RANGE = 4 * 1024 * 1024;
const READ_CONCURRENCY = 16;
/**
 * Raw bytes inflated or deltified between returns to the event loop. The
 * self binding runs this route on the SAME isolate and thread as the Repo
 * DO that called it (measured: the DO stalled for 1–2 s per chunk and
 * answered "Durable Object is overloaded" while a cut ran), so the builder
 * must yield as often as a long DO walk does: about 2 MiB of raw content is
 * a few milliseconds of work.
 */
const YIELD_BYTES = 2 * 1024 * 1024;
const yieldToEventLoop: Effect.Effect<void> = Effect.promise(
  () => new Promise<void>((resolve) => setTimeout(resolve, 0)),
);

const TYPE_RANK: Record<number, number> = { 1: 0, 4: 1, 2: 2, 3: 3 };

/** git's OFS_DELTA base distance encoding. */
const encodeOfs = (distance: number): Uint8Array => {
  const bytes = [distance & 0x7f];
  let d = Math.floor(distance / 128);
  while (d > 0) {
    d -= 1;
    bytes.unshift(0x80 | (d & 0x7f));
    d = Math.floor(d / 128);
  }
  return Uint8Array.from(bytes);
};

const storeError = (reason: string) => StoreError.make({ reason: `delta bundle: ${reason}` });

/** Streams pack bytes into a multipart upload in equal parts, hashing as it goes. */
const makePackWriter = (upload: BlobMultipart) => {
  const sha = makeSha1();
  const parts: Array<UploadedPart> = [];
  let part = new Uint8Array(PART_BYTES);
  let fill = 0;
  let written = 0;
  const flushPart = (bytes: Uint8Array) =>
    upload.uploadPart(parts.length + 1, bytes).pipe(
      Effect.map((uploaded) => {
        parts.push(uploaded);
      }),
    );
  const write = (bytes: Uint8Array, hash = true) =>
    Effect.gen(function* () {
      if (hash) sha.update(bytes);
      written += bytes.length;
      let at = 0;
      while (at < bytes.length) {
        const n = Math.min(PART_BYTES - fill, bytes.length - at);
        part.set(bytes.subarray(at, at + n), fill);
        fill += n;
        at += n;
        if (fill === PART_BYTES) {
          yield* flushPart(part);
          part = new Uint8Array(PART_BYTES);
          fill = 0;
        }
      }
    });
  const finish = Effect.gen(function* () {
    const trailer = sha.digest();
    yield* write(trailer, false);
    if (fill > 0 || parts.length === 0) yield* flushPart(part.slice(0, fill));
    yield* upload.complete(parts);
    return written;
  });
  return { write, finish, offset: () => written };
};

/** Reads the stored bytes of one chunk of entries: rows over RPC, packs by coalesced ranges. */
const readChunk = (
  chunk: ReadonlyArray<BundlePlanEntry>,
  deps: DeltaBundleDeps,
): Effect.Effect<Map<string, Uint8Array>, StoreError, RuntimeContext> =>
  Effect.gen(function* () {
    const out = new Map<string, Uint8Array>();
    const rows = chunk.filter((entry) => entry.location === "row").map((entry) => entry.oid);
    for (let at = 0; at < rows.length; at += 1000) {
      const got = yield* deps.readRows(rows.slice(at, at + 1000));
      for (const [oid, bytes] of got) out.set(oid, bytes);
    }
    // Packed objects: sorted per pack, merged into ranges.
    const byKey = new Map<string, Array<BundlePlanEntry>>();
    const whole: Array<BundlePlanEntry> = [];
    for (const entry of chunk) {
      if (entry.location === "pack" && entry.key !== undefined && entry.offset !== undefined) {
        let list = byKey.get(entry.key);
        if (list === undefined) byKey.set(entry.key, (list = []));
        list.push(entry);
      } else if (entry.location === "r2" && entry.key !== undefined) {
        whole.push(entry);
      }
    }
    const ranges: Array<{
      key: string;
      start: number;
      end: number;
      members: Array<BundlePlanEntry>;
    }> = [];
    for (const [key, list] of byKey) {
      list.sort((a, b) => a.offset! - b.offset!);
      let current: (typeof ranges)[number] | undefined;
      for (const entry of list) {
        const start = entry.offset!;
        const end = start + entry.zsize;
        if (
          current !== undefined &&
          start - current.end <= COALESCE_GAP &&
          Math.max(end, current.end) - current.start <= MAX_RANGE
        ) {
          current.end = Math.max(current.end, end);
          current.members.push(entry);
        } else {
          current = { key, start, end, members: [entry] };
          ranges.push(current);
        }
      }
    }
    const read = (key: string, range?: { offset: number; length: number }) =>
      deps.blobs.get(key, range).pipe(
        Effect.flatMap((body) =>
          body === null
            ? Effect.fail(new BlobStoreError({ reason: `missing ${key}` }))
            : body.bytes,
        ),
        Effect.mapError((error) => storeError(`read ${key}: ${error.reason}`)),
      );
    yield* Effect.forEach(
      ranges,
      (range) =>
        read(range.key, { offset: range.start, length: range.end - range.start }).pipe(
          Effect.map((bytes) => {
            for (const entry of range.members) {
              const at = entry.offset! - range.start;
              out.set(entry.oid, bytes.slice(at, at + entry.zsize));
            }
          }),
        ),
      { concurrency: READ_CONCURRENCY, discard: true },
    );
    yield* Effect.forEach(
      whole,
      (entry) => read(entry.key!).pipe(Effect.map((bytes) => void out.set(entry.oid, bytes))),
      { concurrency: READ_CONCURRENCY, discard: true },
    );
    return out;
  });

interface WindowEntry {
  readonly type: number;
  readonly content: Uint8Array;
  readonly offset: number;
  readonly depth: number;
  index?: DeltaIndex | undefined;
}

export interface DeltaBundleStats {
  readonly objects: number;
  readonly deltas: number;
  readonly bytes: number;
}

/**
 * Builds the bundle described by `plan` and writes it (and its `.oids`
 * member list) to the blob store. Returns what the repo records.
 */
export const buildDeltaBundle = (
  plan: BundlePlan,
  deps: DeltaBundleDeps,
): Effect.Effect<
  { readonly info: BundleInfo; readonly stats: DeltaBundleStats },
  StoreError,
  RuntimeContext
> =>
  Effect.gen(function* () {
    // git's pack-objects order: type, then name, then size descending.
    const order = plan.entries
      .map((entry, i) => ({ entry, i }))
      .sort((a, b) => {
        const t = (TYPE_RANK[a.entry.type] ?? 9) - (TYPE_RANK[b.entry.type] ?? 9);
        if (t !== 0) return t;
        if (a.entry.type === 1) return a.i - b.i; // commits keep walk order
        const an = a.entry.name ?? "";
        const bn = b.entry.name ?? "";
        if (an !== bn) return an < bn ? -1 : 1;
        return b.entry.size - a.entry.size || a.i - b.i;
      })
      .map((item) => item.entry);

    const upload = yield* deps.blobs
      .multipart(plan.key)
      .pipe(Effect.mapError((error) => storeError(`multipart: ${error.reason}`)));
    const writer = makePackWriter(upload);
    const header = new Uint8Array(12);
    header.set([0x50, 0x41, 0x43, 0x4b, 0, 0, 0, 2]);
    new DataView(header.buffer).setUint32(8, order.length);
    let deltas = 0;
    const window: Array<WindowEntry> = [];
    let sinceYield = 0;
    let windowBytes = 0;

    const body = Effect.gen(function* () {
      yield* writer.write(header);
      let at = 0;
      while (at < order.length) {
        let bytes = 0;
        let end = at;
        while (end < order.length && (end === at || bytes + order[end]!.zsize <= CHUNK_BYTES)) {
          bytes += order[end]!.zsize;
          end++;
        }
        const chunk = order.slice(at, end);
        const stored = yield* readChunk(chunk, deps);
        for (const entry of chunk) {
          const zdata = stored.get(entry.oid);
          if (zdata === undefined) return yield* storeError(`no bytes for ${entry.oid}`);
          const offset = writer.offset();
          const deltaable =
            (entry.type === 2 || entry.type === 3) &&
            entry.size >= 32 &&
            entry.size <= MAX_DELTA_OBJECT;
          if (!deltaable) {
            yield* writer.write(encodeTypeSize(entry.type as PackEntryType, entry.size));
            yield* writer.write(zdata);
            continue;
          }
          sinceYield += entry.size;
          if (sinceYield >= YIELD_BYTES) {
            sinceYield = 0;
            yield* yieldToEventLoop;
          }
          const content = new Uint8Array(inflateSync(zdata));
          if (content.length !== entry.size) {
            return yield* storeError(`size mismatch for ${entry.oid}`);
          }
          let best: { delta: Uint8Array; base: WindowEntry } | undefined;
          for (let w = window.length - 1; w >= 0; w--) {
            const base = window[w]!;
            if (base.type !== entry.type || base.depth >= MAX_DEPTH) continue;
            // Wildly different sizes do not delta well (git skips them too).
            if (base.content.length < content.length / 16) continue;
            const limit = best === undefined ? content.length / 2 : best.delta.length - 1;
            if (limit <= 16) break;
            base.index ??= makeDeltaIndex(base.content);
            const delta = encodeDelta(base.index, content, limit);
            if (delta !== undefined) {
              best = { delta, base };
              if (delta.length < content.length / 64) break;
            }
          }
          let depth = 0;
          let written = false;
          if (best !== undefined) {
            const zdelta = new Uint8Array(deflateSync(best.delta));
            if (zdelta.length < zdata.length) {
              yield* writer.write(encodeTypeSize(6 as PackEntryType, best.delta.length));
              yield* writer.write(encodeOfs(offset - best.base.offset));
              yield* writer.write(zdelta);
              depth = best.base.depth + 1;
              deltas++;
              written = true;
            }
          }
          if (!written) {
            yield* writer.write(encodeTypeSize(entry.type as PackEntryType, entry.size));
            yield* writer.write(zdata);
          }
          window.push({ type: entry.type, content, offset, depth });
          windowBytes += content.length;
          while (window.length > WINDOW || (windowBytes > WINDOW_BYTES && window.length > 1)) {
            windowBytes -= window.shift()!.content.length;
          }
        }
        at = end;
      }
      return yield* writer.finish;
    }).pipe(
      Effect.mapError((error) => (error._tag === "StoreError" ? error : storeError(error.reason))),
    );

    const size = yield* body.pipe(Effect.tapError(() => upload.abort.pipe(Effect.ignore)));
    // The pre-framed twin (Keys.ts `bundleSidebandKey`): a delta pack's
    // bytes are only known once written, so it is framed from a read back.
    const pack = yield* deps.blobs
      .get(plan.key)
      .pipe(Effect.mapError((error) => storeError(`read ${plan.key}: ${error.reason}`)));
    if (pack === null) return yield* storeError(`read ${plan.key}: missing`);
    yield* deps.blobs
      .put(bundleSidebandKey(plan.repoId, plan.refsHash), pack.stream.pipe(sidebandRechunk(1)), {
        contentLength: sidebandFramedLength(size),
      })
      .pipe(Effect.mapError((error) => storeError(`sideband twin: ${error.reason}`)));
    yield* deps.blobs
      .put(plan.key.replace(/\.pack$/, ".oids"), encodeBundleMembers(plan.entries))
      .pipe(Effect.mapError((error) => storeError(`members: ${error.reason}`)));
    return {
      info: {
        refsHash: plan.refsHash,
        key: plan.key,
        objectCount: order.length,
        size,
        refs: plan.refs,
        createdAt: yield* Clock.currentTimeMillis,
      },
      stats: { objects: order.length, deltas, bytes: size },
    };
  });

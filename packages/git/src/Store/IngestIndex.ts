/**
 * Compact per-object bookkeeping for push ingest (DESIGN §22.16).
 *
 * A history push carries tens of thousands of objects. Keeping one JS
 * object per entry in `Map`s keyed by offset and by hex oid — each holding
 * the entry's inflated content or fresh zlib for later delta bases — cost
 * several hundred bytes per object before any content, and the content of
 * every tree and commit on top (34 MiB of trees alone for vite's history).
 * Inside a 128 MB isolate that, not the pack bytes, decided how large a
 * push could be.
 *
 * {@link EntryIndex} keeps the same facts in growable typed arrays: about
 * 70 bytes per entry, no content. Where an entry's bytes can be read back
 * from is recorded as a location (the wire pack span, a range of a blob
 * written during ingest, or an in-memory pin for small unspilled pushes).
 * {@link OidMap} is an open-addressed table over 20-byte binary oids.
 */
import type { ObjectType } from "../Protocol/ObjectCodec.ts";

/** Where an entry's (compressed or content) bytes can be read back from. */
export const LocNone = 0;
/** Its zlib is the wire pack's own span at `dataOffset` (a non-delta entry). */
export const LocWire = 1;
/** Its fresh zlib is `[locOffset, locOffset + locLength)` of blob `locKey`. */
export const LocBlob = 2;
/** Its bytes are pinned in memory by the caller (small, unspilled pushes). */
export const LocMemory = 3;
/** Its fresh zlib is queued for the next ingest blob write. */
export const LocPending = 4;

const HEX = "0123456789abcdef";

/** Writes a 40-char hex oid as 20 bytes at `out[at]`. */
export const writeOid = (hex: string, out: Uint8Array, at: number): void => {
  for (let i = 0; i < 20; i++) {
    const hi = hex.charCodeAt(2 * i);
    const lo = hex.charCodeAt(2 * i + 1);
    out[at + i] =
      ((hi <= 57 ? hi - 48 : (hi | 32) - 87) << 4) | (lo <= 57 ? lo - 48 : (lo | 32) - 87);
  }
};

/** Reads 20 bytes at `bytes[at]` as a 40-char hex oid. */
export const readOid = (bytes: Uint8Array, at: number): string => {
  let out = "";
  for (let i = 0; i < 20; i++) {
    const b = bytes[at + i]!;
    out += HEX[b >> 4]! + HEX[b & 0x0f]!;
  }
  return out;
};

/**
 * A set of oids, or a map from oid to a non-negative integer, stored as
 * 20-byte keys in one buffer with an open-addressed index (about 28 bytes
 * per oid against ~120 for a `Set<string>`).
 */
export class OidMap {
  private keys = new Uint8Array(20 * 1024);
  private values = new Int32Array(1024);
  private table = new Int32Array(2048).fill(-1);
  private mask = 2047;
  private scratch = new Uint8Array(20);
  size = 0;

  private slotOf(key: Uint8Array, at: number): number {
    // SHA-1 bytes are uniform: the first four make a fine hash.
    let slot =
      ((key[at]! << 24) | (key[at + 1]! << 16) | (key[at + 2]! << 8) | key[at + 3]!) & this.mask;
    while (true) {
      const entry = this.table[slot]!;
      if (entry < 0) return slot;
      let equal = true;
      const base = entry * 20;
      for (let i = 0; i < 20; i++) {
        if (this.keys[base + i] !== key[at + i]) {
          equal = false;
          break;
        }
      }
      if (equal) return slot;
      slot = (slot + 1) & this.mask;
    }
  }

  private grow(): void {
    const keys = new Uint8Array(this.keys.length * 2);
    keys.set(this.keys);
    this.keys = keys;
    const values = new Int32Array(this.values.length * 2);
    values.set(this.values);
    this.values = values;
    this.table = new Int32Array(this.table.length * 2).fill(-1);
    this.mask = this.table.length - 1;
    for (let i = 0; i < this.size; i++) this.table[this.slotOf(this.keys, i * 20)] = i;
  }

  /** The value stored for `oid`, or -1. */
  get(oid: string): number {
    writeOid(oid, this.scratch, 0);
    const entry = this.table[this.slotOf(this.scratch, 0)]!;
    return entry < 0 ? -1 : this.values[entry]!;
  }

  has(oid: string): boolean {
    return this.get(oid) >= 0;
  }

  /** Sets `oid` to `value` (≥ 0); an existing key keeps its first value. */
  set(oid: string, value = 0): void {
    writeOid(oid, this.scratch, 0);
    const slot = this.slotOf(this.scratch, 0);
    if (this.table[slot]! >= 0) return;
    if (this.size === this.values.length) {
      this.grow();
      this.set(oid, value);
      return;
    }
    this.keys.set(this.scratch, this.size * 20);
    this.values[this.size] = value;
    this.table[slot] = this.size;
    this.size += 1;
  }

  /** Every key, as hex. */
  *oids(): Generator<string> {
    for (let i = 0; i < this.size; i++) yield readOid(this.keys, i * 20);
  }
}

const growF64 = (a: Float64Array, n: number) => {
  const out = new Float64Array(n);
  out.set(a);
  return out;
};

/**
 * Every pack entry the ingest has seen, in pack order: its header offset,
 * data span, type and (once known) oid, and where its bytes can be read
 * back from. Lookups by header offset (OFS_DELTA bases) are a binary
 * search; lookups by oid (REF_DELTA bases) go through an {@link OidMap}.
 */
export class EntryIndex {
  size = 0;
  private cap = 1024;
  offsets = new Float64Array(this.cap);
  dataOffsets = new Float64Array(this.cap);
  spans = new Float64Array(this.cap);
  /** 0 until known (an unresolved delta's type comes from its base). */
  types = new Uint8Array(this.cap);
  loc = new Uint8Array(this.cap);
  locKey = new Uint32Array(this.cap);
  locOffset = new Float64Array(this.cap);
  locLength = new Float64Array(this.cap);
  private oidBytes = new Uint8Array(20 * this.cap);
  private readonly byOid = new OidMap();
  /** Entries registered out of offset order (never expected; kept correct). */
  private stray: Map<number, number> | undefined;

  private grow(): void {
    const cap = this.cap * 2;
    this.offsets = growF64(this.offsets, cap);
    this.dataOffsets = growF64(this.dataOffsets, cap);
    this.spans = growF64(this.spans, cap);
    this.locOffset = growF64(this.locOffset, cap);
    this.locLength = growF64(this.locLength, cap);
    const types = new Uint8Array(cap);
    types.set(this.types);
    this.types = types;
    const loc = new Uint8Array(cap);
    loc.set(this.loc);
    this.loc = loc;
    const locKey = new Uint32Array(cap);
    locKey.set(this.locKey);
    this.locKey = locKey;
    const oidBytes = new Uint8Array(20 * cap);
    oidBytes.set(this.oidBytes);
    this.oidBytes = oidBytes;
    this.cap = cap;
  }

  /** Registers an entry at header `offset`; returns its index. */
  add(offset: number, dataOffset: number, span: number): number {
    if (this.size === this.cap) this.grow();
    const i = this.size++;
    this.offsets[i] = offset;
    this.dataOffsets[i] = dataOffset;
    this.spans[i] = span;
    if (i > 0 && offset <= this.offsets[i - 1]!) {
      this.stray ??= new Map();
      this.stray.set(offset, i);
    }
    return i;
  }

  /** The entry whose header is at `offset`, or -1. */
  atOffset(offset: number): number {
    const stray = this.stray?.get(offset);
    if (stray !== undefined) return stray;
    let lo = 0;
    let hi = this.size - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >>> 1;
      const at = this.offsets[mid]!;
      if (at === offset) return mid;
      if (at < offset) lo = mid + 1;
      else hi = mid - 1;
    }
    return -1;
  }

  /** Records the entry's object id and type once known. */
  identify(i: number, oid: string, type: ObjectType): void {
    this.types[i] = type;
    writeOid(oid, this.oidBytes, i * 20);
    this.byOid.set(oid, i);
  }

  oid(i: number): string {
    return readOid(this.oidBytes, i * 20);
  }

  /** The identified entry with this oid, or -1. */
  withOid(oid: string): number {
    return this.byOid.get(oid);
  }

  locate(i: number, kind: number, key = 0, offset = 0, length = 0): void {
    this.loc[i] = kind;
    this.locKey[i] = key;
    this.locOffset[i] = offset;
    this.locLength[i] = length;
  }
}

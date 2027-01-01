/**
 * Git delta ENCODING (DESIGN §22.19) — the inverse of `Delta.ts`.
 *
 * Objects are stored undeltified (one zlib stream each), so a clone bundle
 * cut from them was ~4x the size of the same history packed by git. The
 * bundle builder deltifies with this encoder: the source (base) is indexed
 * in {@link BLOCK}-byte blocks, the target is scanned with a rolling hash,
 * and every match is extended forwards and backwards into a copy op;
 * unmatched bytes become insert ops. The output is git's delta format
 * (`varint(src size) varint(target size)` then copy/insert ops), so any git
 * client resolves it. Pure and synchronous: no I/O, no Effect.
 */

/** Bytes per indexed source block (git's `diff-delta.c` uses 16). */
const BLOCK = 16;
/** Candidate source positions tried per target position. */
const MAX_CHAIN = 32;
/** Largest copy op emitted (git decodes a size of 0 as 0x10000; never emitted). */
const MAX_COPY = 0xffff;
/** Largest insert op (one length byte, high bit clear). */
const MAX_INSERT = 0x7f;
const PRIME = 0x01000193;

/** `PRIME^(BLOCK-1)` mod 2^32, for removing the outgoing byte of the rolling hash. */
const OUT_FACTOR = (() => {
  let f = 1;
  for (let i = 0; i < BLOCK - 1; i++) f = Math.imul(f, PRIME);
  return f >>> 0;
})();

const hashBlock = (bytes: Uint8Array, at: number): number => {
  let h = 0;
  for (let i = 0; i < BLOCK; i++) h = (Math.imul(h, PRIME) + bytes[at + i]!) >>> 0;
  return h;
};

/** A source indexed for repeated delta attempts against it. */
export interface DeltaIndex {
  readonly source: Uint8Array;
  readonly mask: number;
  /** Bucket heads: a block start + 1 (0 = empty). */
  readonly heads: Int32Array;
  /** Chain links, indexed by block number: the next block start + 1. */
  readonly next: Int32Array;
}

/** Indexes `source` at every {@link BLOCK}-aligned offset. */
export const makeDeltaIndex = (source: Uint8Array): DeltaIndex => {
  const blocks = Math.floor(source.length / BLOCK);
  let size = 16;
  while (size < blocks) size <<= 1;
  const heads = new Int32Array(size);
  const next = new Int32Array(Math.max(blocks, 1));
  const mask = size - 1;
  // Later blocks first, so chains start from the earliest offset (git's order).
  for (let b = blocks - 1; b >= 0; b--) {
    const at = b * BLOCK;
    const bucket = hashBlock(source, at) & mask;
    next[b] = heads[bucket]!;
    heads[bucket] = at + 1;
  }
  return { source, mask, heads, next };
};

class Output {
  bytes: Uint8Array;
  length = 0;
  constructor(capacity: number) {
    this.bytes = new Uint8Array(Math.max(64, capacity));
  }
  private ensure(extra: number) {
    if (this.length + extra <= this.bytes.length) return;
    let cap = this.bytes.length * 2;
    while (cap < this.length + extra) cap *= 2;
    const grown = new Uint8Array(cap);
    grown.set(this.bytes.subarray(0, this.length));
    this.bytes = grown;
  }
  byte(value: number) {
    this.ensure(1);
    this.bytes[this.length++] = value;
  }
  copyFrom(src: Uint8Array, start: number, end: number) {
    this.ensure(end - start);
    this.bytes.set(src.subarray(start, end), this.length);
    this.length += end - start;
  }
  varint(value: number) {
    let v = value;
    while (v >= 0x80) {
      this.byte((v & 0x7f) | 0x80);
      v = Math.floor(v / 128);
    }
    this.byte(v);
  }
}

const emitInsert = (out: Output, target: Uint8Array, start: number, end: number) => {
  for (let at = start; at < end; at += MAX_INSERT) {
    const n = Math.min(MAX_INSERT, end - at);
    out.byte(n);
    out.copyFrom(target, at, at + n);
  }
};

const emitCopy = (out: Output, offset: number, length: number) => {
  let off = offset;
  let left = length;
  while (left > 0) {
    const n = Math.min(MAX_COPY, left);
    let cmd = 0x80;
    const tail: Array<number> = [];
    for (let k = 0; k < 4; k++) {
      const b = Math.floor(off / 2 ** (8 * k)) & 0xff;
      if (b !== 0) {
        cmd |= 1 << k;
        tail.push(b);
      }
    }
    for (let k = 0; k < 2; k++) {
      const b = (n >> (8 * k)) & 0xff;
      if (b !== 0) {
        cmd |= 0x10 << k;
        tail.push(b);
      }
    }
    out.byte(cmd);
    for (const b of tail) out.byte(b);
    off += n;
    left -= n;
  }
};

/**
 * Encodes `target` as a delta against the indexed source. Returns
 * `undefined` when the delta would exceed `maxSize` bytes (the caller then
 * keeps the whole object), so a hopeless attempt stops early.
 */
export const encodeDelta = (
  index: DeltaIndex,
  target: Uint8Array,
  maxSize: number,
): Uint8Array | undefined => {
  const source = index.source;
  const out = new Output(Math.min(maxSize, target.length) + 32);
  out.varint(source.length);
  out.varint(target.length);
  const tlen = target.length;
  let pending = 0; // start of bytes not yet emitted
  let i = 0;
  if (tlen >= BLOCK && source.length >= BLOCK) {
    let h = hashBlock(target, 0);
    while (i + BLOCK <= tlen) {
      let bestLen = 0;
      let bestAt = 0;
      let candidate = index.heads[h & index.mask]!;
      for (let tries = 0; candidate !== 0 && tries < MAX_CHAIN; tries++) {
        const at = candidate - 1;
        let len = 0;
        const limit = Math.min(source.length - at, tlen - i);
        while (len < limit && source[at + len] === target[i + len]) len++;
        if (len > bestLen) {
          bestLen = len;
          bestAt = at;
          if (len === limit) break;
        }
        candidate = index.next[at / BLOCK]!;
      }
      if (bestLen >= BLOCK) {
        // Grow the match backwards into bytes not yet emitted.
        while (bestAt > 0 && i > pending && source[bestAt - 1] === target[i - 1]) {
          bestAt--;
          i--;
          bestLen++;
        }
        emitInsert(out, target, pending, i);
        emitCopy(out, bestAt, bestLen);
        i += bestLen;
        pending = i;
        if (out.length > maxSize) return undefined;
        if (i + BLOCK <= tlen) h = hashBlock(target, i);
        continue;
      }
      if (i + BLOCK >= tlen) {
        i++;
        break;
      }
      h =
        (Math.imul((h - Math.imul(target[i]!, OUT_FACTOR)) >>> 0, PRIME) + target[i + BLOCK]!) >>>
        0;
      i++;
      if (i - pending > 4096 && out.length + (i - pending) > maxSize) return undefined;
    }
  }
  emitInsert(out, target, pending, tlen);
  if (out.length > maxSize) return undefined;
  return out.bytes.slice(0, out.length);
};

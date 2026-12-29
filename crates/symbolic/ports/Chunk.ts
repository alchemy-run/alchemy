import * as RA from "./Array.ts";
import * as Equivalence from "./Equivalence.ts";
// effect/Chunk
//
// A list that is cheap to add to. The library keeps one as a tree of pieces: here it is
// the list of what it holds, which is all that code reads of it (its items, in order, its
// length, and whether two hold the same).
import { dual, identity, pipe } from "./Function.ts";
import * as O from "./Option.ts";
import * as Order from "./Order.ts";
import * as R from "./Result.ts";

const normalize = (n) => (n > 0 ? Math.floor(n) : 0);
const normalizeNonEmpty = (n) => Math.max(1, normalize(n));
//= export makeEquivalence
const makeChunk = (array) => Internal.make("Chunk", { length: array.length, $iterate: array });
export const isChunk = (u) => Internal.is(u, "Chunk");
const _empty = makeChunk([]);
//= export empty
//= export make
export const of = (a) => makeChunk([a]);
export const fromIterable = (self) =>
  isChunk(self) ? self : fromArrayUnsafe(RA.fromIterable(self));
// What a chunk holds. Of what is no chunk the library reads a field that is not there,
// which throws.
export const toReadonlyArray = (self) => {
  if (!isChunk(self)) {
    throw new TypeError("Cannot read properties of undefined (reading '_tag')");
  }
  return self.$iterate;
};
export const toArray = (self) => toReadonlyArray(self).slice();
export const reverse = (self) => fromArrayUnsafe(RA.reverse(toReadonlyArray(self)));
export const get = dual(2, (self, index) => {
  const i = Math.floor(index);
  return i >= 0 && i < self.length ? O.some(toReadonlyArray(self)[i]) : O.none();
});
export const fromArrayUnsafe = (self) => {
  if (self.length === 0) return empty();
  if (self.length === 1) return of(self[0]);
  // The library takes what it is given for a list without asking.
  if (Internal.kind(self) !== "array") return Internal.unread("a chunk made of what is no list");
  return makeChunk(self);
};
//= export fromNonEmptyArrayUnsafe
export const getUnsafe = dual(2, (self, index) => {
  const i = Math.floor(index);
  if (!(i >= 0 && i < self.length)) {
    throw new Error(`Index out of bounds: ${i}`);
  }
  return toReadonlyArray(self)[i];
});
//= export append
//= export prepend
export const take = dual(2, (self, _n) => {
  const n = normalize(_n);
  if (n <= 0) {
    return _empty;
  } else if (n >= self.length) {
    return self;
  } else {
    return fromArrayUnsafe(toReadonlyArray(self).slice(0, n));
  }
});
export const drop = dual(2, (self, _n) => {
  const n = normalize(_n);
  if (n <= 0) {
    return self;
  } else if (n >= self.length) {
    return _empty;
  } else {
    return fromArrayUnsafe(toReadonlyArray(self).slice(n));
  }
});
export const dropRight = dual(2, (self, n) =>
  take(self, self.length - Math.min(normalize(n), self.length)),
);
//= export dropWhile
//= export prependAll
export const appendAll = dual(2, (self, that) => {
  const left = toReadonlyArray(self);
  if (left.length === 0) {
    return that;
  }
  const right = toReadonlyArray(that);
  if (right.length === 0) {
    return self;
  }
  return fromArrayUnsafe([...left, ...right]);
});
//= export filterMap
//= export filter
//= export filterMapWhile
//= export compact
export const flatMap = dual(2, (self, f) => {
  const as = toReadonlyArray(self);
  if (as.length === 1) {
    return f(as[0], 0);
  }
  let out = _empty;
  for (let i = 0; i < as.length; i++) {
    const made = f(as[i], i);
    out = i === 0 ? made : appendAll(out, made);
  }
  return out;
});
export const forEach = dual(2, (self, f) => {
  const as = toReadonlyArray(self);
  for (let i = 0; i < as.length; i++) {
    f(as[i], i, as);
  }
  return undefined;
});
//= export flatten
export const chunksOf = dual(2, (self, n) => {
  const size = normalizeNonEmpty(n);
  const gr = [];
  let current = [];
  for (const a of toReadonlyArray(self)) {
    current.push(a);
    if (current.length >= size) {
      gr.push(fromArrayUnsafe(current));
      current = [];
    }
  }
  if (current.length > 0) {
    gr.push(fromArrayUnsafe(current));
  }
  return fromArrayUnsafe(gr);
});
//= export intersection
//= export isEmpty
//= export isNonEmpty
//= export head
//= export headUnsafe
//= export headNonEmpty
//= export last
//= export lastUnsafe
//= export lastNonEmpty
export const map = dual(2, (self, f) =>
  fromArrayUnsafe(
    pipe(
      toReadonlyArray(self),
      RA.map((a, i) => f(a, i)),
    ),
  ),
);
//= export mapAccum
//= export partition
//= export separate
//= export size
//= export sort
//= export sortWith
//= export splitAt
export const splitNonEmptyAt = dual(2, (self, n) => {
  const _n = normalizeNonEmpty(n);
  return _n >= self.length ? [self, empty()] : [take(self, _n), drop(self, _n)];
});
export const split = dual(2, (self, n) =>
  chunksOf(self, Math.ceil(self.length / normalizeNonEmpty(n))),
);
//= export splitWhere
//= export tail
//= export tailNonEmpty
export const takeRight = dual(2, (self, n) =>
  drop(self, self.length - Math.min(normalize(n), self.length)),
);
//= export takeWhile
//= export union
//= export dedupe
//= export dedupeAdjacent
//= export unzip
//= export zipWith
//= export zip
//= export remove
//= export modify
//= export replace
//= export makeBy
//= export range
//= export contains
//= export containsWith
//= export findFirst
//= export findFirstIndex
//= export findLast
//= export findLastIndex
//= export every
//= export some
//= export join
//= export reduce
//= export reduceRight
//= export differenceWith
//= export difference

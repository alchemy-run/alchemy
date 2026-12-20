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
export const makeEquivalence = (isEquivalent) =>
  Equivalence.make((self, that) => {
    if (self.length !== that.length) {
      return false;
    }
    const as = toReadonlyArray(self);
    const bs = toReadonlyArray(that);
    for (let i = 0; i < as.length; i++) {
      if (!isEquivalent(as[i], bs[i])) {
        return false;
      }
    }
    return true;
  });
const makeChunk = (array) => Internal.make("Chunk", { length: array.length, $iterate: array });
export const isChunk = (u) => Internal.is(u, "Chunk");
const _empty = makeChunk([]);
export const empty = () => _empty;
export const make = (...as) => fromNonEmptyArrayUnsafe(as);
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
export const fromNonEmptyArrayUnsafe = (self) => fromArrayUnsafe(self);
export const getUnsafe = dual(2, (self, index) => {
  const i = Math.floor(index);
  if (!(i >= 0 && i < self.length)) {
    throw new Error(`Index out of bounds: ${i}`);
  }
  return toReadonlyArray(self)[i];
});
export const append = dual(2, (self, a) => appendAll(self, of(a)));
export const prepend = dual(2, (self, elem) => appendAll(of(elem), self));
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
export const dropWhile = dual(2, (self, predicate) => {
  const arr = toReadonlyArray(self);
  const len = arr.length;
  let i = 0;
  while (i < len && predicate(arr[i])) {
    i++;
  }
  return drop(self, i);
});
export const prependAll = dual(2, (self, that) => appendAll(that, self));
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
export const filterMap = dual(2, (self, f) => {
  const as = toReadonlyArray(self);
  const out = [];
  for (let i = 0; i < as.length; i++) {
    const result = f(as[i], i);
    if (R.isSuccess(result)) {
      out.push(result.success);
    }
  }
  return fromArrayUnsafe(out);
});
export const filter = dual(2, (self, predicate) =>
  fromArrayUnsafe(RA.filter(toReadonlyArray(self), predicate)),
);
export const filterMapWhile = dual(2, (self, f) => {
  const out = [];
  for (const a of self) {
    const result = f(a);
    if (R.isSuccess(result)) {
      out.push(result.success);
    } else {
      break;
    }
  }
  return fromArrayUnsafe(out);
});
export const compact = (self) => {
  const out = [];
  for (const option of self) {
    if (O.isSome(option)) {
      out.push(option.value);
    }
  }
  return fromArrayUnsafe(out);
};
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
export const flatten = flatMap(identity);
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
export const intersection = dual(2, (self, that) =>
  fromArrayUnsafe(RA.intersection(toReadonlyArray(self), toReadonlyArray(that))),
);
export const isEmpty = (self) => self.length === 0;
export const isNonEmpty = (self) => self.length > 0;
export const head = get(0);
export const headUnsafe = (self) => getUnsafe(self, 0);
export const headNonEmpty = headUnsafe;
export const last = (self) => get(self, self.length - 1);
export const lastUnsafe = (self) => getUnsafe(self, self.length - 1);
export const lastNonEmpty = lastUnsafe;
export const map = dual(2, (self, f) =>
  fromArrayUnsafe(
    pipe(
      toReadonlyArray(self),
      RA.map((a, i) => f(a, i)),
    ),
  ),
);
export const mapAccum = dual(3, (self, s, f) => {
  const [s1, as] = RA.mapAccum(self, s, f);
  return [s1, fromArrayUnsafe(as)];
});
export const partition = dual(2, (self, f) => {
  const [passes, fails] = RA.partition(self, f);
  return [fromArrayUnsafe(passes), fromArrayUnsafe(fails)];
});
export const separate = (self) =>
  pipe(RA.separate(toReadonlyArray(self)), ([l, r]) => [fromArrayUnsafe(l), fromArrayUnsafe(r)]);
export const size = (self) => self.length;
export const sort = dual(2, (self, O) => fromArrayUnsafe(RA.sort(toReadonlyArray(self), O)));
export const sortWith = dual(3, (self, f, order) => sort(self, Order.mapInput(order, f)));
export const splitAt = dual(2, (self, n) => [take(self, n), drop(self, n)]);
export const splitNonEmptyAt = dual(2, (self, n) => {
  const _n = normalizeNonEmpty(n);
  return _n >= self.length ? [self, empty()] : [take(self, _n), drop(self, _n)];
});
export const split = dual(2, (self, n) =>
  chunksOf(self, Math.ceil(self.length / normalizeNonEmpty(n))),
);
export const splitWhere = dual(2, (self, predicate) => {
  let i = 0;
  for (const a of toReadonlyArray(self)) {
    if (predicate(a)) {
      break;
    } else {
      i++;
    }
  }
  return splitAt(self, i);
});
export const tail = (self) => (self.length > 0 ? O.some(drop(self, 1)) : O.none());
export const tailNonEmpty = (self) => drop(self, 1);
export const takeRight = dual(2, (self, n) =>
  drop(self, self.length - Math.min(normalize(n), self.length)),
);
export const takeWhile = dual(2, (self, predicate) => {
  const out = [];
  for (const a of toReadonlyArray(self)) {
    if (predicate(a)) {
      out.push(a);
    } else {
      break;
    }
  }
  return fromArrayUnsafe(out);
});
export const union = dual(2, (self, that) =>
  fromArrayUnsafe(RA.union(toReadonlyArray(self), toReadonlyArray(that))),
);
export const dedupe = (self) => fromArrayUnsafe(RA.dedupe(toReadonlyArray(self)));
export const dedupeAdjacent = (self) => fromArrayUnsafe(RA.dedupeAdjacent(self));
export const unzip = (self) => {
  const [left, right] = RA.unzip(toReadonlyArray(self));
  return [fromArrayUnsafe(left), fromArrayUnsafe(right)];
};
export const zipWith = dual(3, (self, that, f) =>
  fromArrayUnsafe(RA.zipWith(toReadonlyArray(self), toReadonlyArray(that), f)),
);
export const zip = dual(2, (self, that) => zipWith(self, that, (a, b) => [a, b]));
export const remove = dual(2, (self, i) => fromArrayUnsafe(RA.remove(toReadonlyArray(self), i)));
export const modify = dual(3, (self, i, f) =>
  pipe(RA.modify(toReadonlyArray(self), i, f), O.map(fromArrayUnsafe)),
);
export const replace = dual(3, (self, i, b) => modify(self, i, () => b));
export const makeBy = dual(2, (n, f) => fromNonEmptyArrayUnsafe(RA.makeBy(n, f)));
export const range = (start, end) =>
  start <= end ? makeBy(end - start + 1, (i) => start + i) : of(start);
export const contains = RA.contains;
export const containsWith = RA.containsWith;
export const findFirst = RA.findFirst;
export const findFirstIndex = dual(2, (self, predicate) => RA.findFirstIndex(self, predicate));
export const findLast = dual(2, (self, predicate) => RA.findLast(toReadonlyArray(self), predicate));
export const findLastIndex = dual(2, (self, predicate) =>
  RA.findLastIndex(toReadonlyArray(self), predicate),
);
export const every = dual(2, (self, refinement) => {
  const as = toReadonlyArray(self);
  for (let i = 0; i < as.length; i++) {
    if (!refinement(as[i])) {
      return false;
    }
  }
  return true;
});
export const some = dual(2, (self, predicate) => {
  const as = toReadonlyArray(self);
  for (let i = 0; i < as.length; i++) {
    if (predicate(as[i])) {
      return true;
    }
  }
  return false;
});
export const join = dual(2, (self, sep) => toReadonlyArray(self).join(sep));
export const reduce = RA.reduce;
export const reduceRight = RA.reduceRight;
export const differenceWith = (isEquivalent) => {
  return dual(2, (self, that) => fromArrayUnsafe(RA.differenceWith(isEquivalent)(self, that)));
};
export const difference = dual(2, (self, that) =>
  fromArrayUnsafe(RA.difference(self, toReadonlyArray(that))),
);

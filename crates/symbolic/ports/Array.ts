import * as doNotation from "./doNotation.ts";
import * as Equal from "./Equal.ts";
import * as Equivalence from "./Equivalence.ts";
// effect/Array
import { dual, identity } from "./Function.ts";
import * as Option from "./Option.ts";
import * as Order from "./Order.ts";
import * as Record from "./Record.ts";
import * as Reducer from "./Reducer.ts";
import * as Result from "./Result.ts";

const normalize = (n) => (n > 0 ? Math.floor(n) : 0);
const normalizeNonEmpty = (n) => Math.max(1, normalize(n));
const isFinite = (n) => typeof n === "number" && n - n === 0;

//= export make
export const makeBy = dual(2, (n, f) => {
  const max = normalizeNonEmpty(n);
  const out = [];
  for (let i = 0; i < max; i++) {
    out.push(f(i));
  }
  return out;
});
//= export range
//= export replicate
export const fromIterable = (collection) =>
  isArray(collection) ? collection : Internal.list(collection);
export const ensure = (self) => (isArray(self) ? self : [self]);
//= export fromRecord
//= export fromOption
//= export match
//= export matchLeft
//= export matchRight
//= export prepend
//= export prependAll
//= export append
//= export appendAll
export const scan = dual(3, (self, b, f) => {
  const out = [b];
  let i = 0;
  for (const a of self) {
    out.push(f(out[i], a));
    i++;
  }
  return out;
});
export const scanRight = dual(3, (self, b, f) => {
  const input = fromIterable(self);
  let out = [b];
  for (let i = input.length - 1; i >= 0; i--) {
    out = [f(out[0], input[i]), ...out];
  }
  return out;
});
export const isArray = (u) => Internal.kind(u) === "array";
//= export isArrayEmpty
//= export isReadonlyArrayEmpty
export const isArrayNonEmpty = (self) => self.length > 0;
export const isReadonlyArrayNonEmpty = isArrayNonEmpty;
//= export length
export function isCanonicalArrayIndex(key) {
  const index = Internal.number(key);
  return (
    Internal.string(index) === key && Internal.isInteger(index) && index >= 0 && index < 4294967295
  );
}
export function isOutOfBounds(i, as) {
  return !isFinite(i) || i < 0 || i >= as.length;
}
//= export get
export const getUnsafe = dual(2, (self, index) => {
  const i = Math.floor(index);
  if (isOutOfBounds(i, self)) {
    throw new Error("Index out of bounds");
  }
  return self[i];
});
//= export unprepend
//= export unappend
//= export head
//= export headNonEmpty
//= export last
//= export lastNonEmpty
//= export tail
//= export tailNonEmpty
//= export init
//= export initNonEmpty
const clampCount = (n, length) => Math.min(normalize(n), length);
//= export take
//= export takeRight
//= export takeWhile
//= export takeWhileFilter
const spanIndex = (self, predicate) => {
  let i = 0;
  for (const a of self) {
    if (!predicate(a, i)) {
      break;
    }
    i++;
  }
  return i;
};
//= export span
//= export drop
//= export dropRight
//= export dropWhile
//= export dropWhileFilter
//= export findFirstIndex
//= export findLastIndex
export const findFirst = dual(2, (self, f) => {
  let i = 0;
  for (const a of self) {
    const o = f(a, i);
    if (typeof o === "boolean") {
      if (o) {
        return Option.some(a);
      }
    } else {
      if (Option.isSome(o)) {
        return o;
      }
    }
    i++;
  }
  return Option.none();
});
//= export findFirstWithIndex
//= export findLast
export const insertAt = dual(3, (self, i, b) => {
  const out = fromIterable(self);
  const index = Math.floor(i);
  if (index !== out.length && isOutOfBounds(index, out)) {
    return Option.none();
  }
  return Option.some([...out.slice(0, index), b, ...out.slice(index)]);
});
//= export replace
export const modify = dual(3, (self, i, f) => {
  const arr = fromIterable(self);
  const index = Math.floor(i);
  if (isOutOfBounds(index, arr)) {
    return Option.none();
  }
  return Option.some([...arr.slice(0, index), f(arr[index]), ...arr.slice(index + 1)]);
});
export const remove = dual(2, (self, i) => {
  const out = fromIterable(self);
  const index = Math.floor(i);
  if (isOutOfBounds(index, out)) {
    return [...out];
  }
  return [...out.slice(0, index), ...out.slice(index + 1)];
});
export const reverse = (self) => {
  let out = [];
  for (const a of fromIterable(self)) {
    out = [a, ...out];
  }
  return out;
};
// An order that gives something that is no number puts nothing before anything, as the
// language's own sort has it.
export const sort = dual(2, (self, O) => Internal.sort(fromIterable(self), O));
export const sortWith = dual(3, (self, f, order) =>
  Internal.sort(
    fromIterable(self).map((a) => [a, f(a)]),
    ([, a], [, b]) => order(a, b),
  ).map(([a]) => a),
);
//= export sortBy
export const zip = dual(2, (self, that) => zipWith(self, that, (a, b) => [a, b]));
export const zipWith = dual(3, (self, that, f) => {
  const as = fromIterable(self);
  const bs = fromIterable(that);
  const out = [];
  const len = Math.min(as.length, bs.length);
  for (let i = 0; i < len; i++) {
    out.push(f(as[i], bs[i]));
  }
  return out;
});
export const unzip = (self) => {
  const input = fromIterable(self);
  const fa = [];
  const fb = [];
  for (let i = 0; i < input.length; i++) {
    fa.push(input[i][0]);
    fb.push(input[i][1]);
  }
  return [fa, fb];
};
export const intersperse = dual(2, (self, middle) => {
  const input = fromIterable(self);
  if (isReadonlyArrayNonEmpty(input)) {
    const out = [headNonEmpty(input)];
    const tail = tailNonEmpty(input);
    for (let i = 0; i < tail.length; i++) {
      out.push(middle);
      out.push(tail[i]);
    }
    return out;
  }
  return [];
});
//= export modifyHeadNonEmpty
//= export setHeadNonEmpty
//= export modifyLastNonEmpty
//= export setLastNonEmpty
//= export rotate
//= export containsWith
//= export contains
export const chop = dual(2, (self, f) => {
  const input = fromIterable(self);
  if (isReadonlyArrayNonEmpty(input)) {
    const first = f(input);
    const out = [first[0]];
    let next = first[1];
    while (isArrayNonEmpty(next)) {
      const more = f(next);
      out.push(more[0]);
      next = more[1];
    }
    return out;
  }
  return [];
});
export const splitAt = dual(2, (self, n) => {
  const input = [...fromIterable(self)];
  const _n = normalize(n);
  if (isReadonlyArrayNonEmpty(input)) {
    if (_n >= 1) {
      return splitAtNonEmpty(input, _n);
    }
    return [[], input];
  }
  return [input, []];
});
export const splitAtNonEmpty = dual(2, (self, n) => {
  const _n = normalizeNonEmpty(n);
  return _n >= self.length
    ? [copy(self), []]
    : [prepend(self.slice(1, _n), headNonEmpty(self)), self.slice(_n)];
});
export const split = dual(2, (self, n) => {
  const input = fromIterable(self);
  return chunksOf(input, Math.ceil(input.length / normalizeNonEmpty(n)));
});
//= export splitWhere
//= export copy
export const pad = dual(3, (self, n, fill) => {
  const length = normalize(n);
  if (self.length >= length) {
    return take(self, length);
  }
  return appendAll(
    self,
    makeBy(length - self.length, () => fill),
  );
});
//= export chunksOf
export const window = dual(2, (self, n) => {
  const input = fromIterable(self);
  const size = normalize(n);
  if (size > 0 && size <= input.length && isReadonlyArrayNonEmpty(input)) {
    const out = [];
    for (let index = 0; index < input.length - (size - 1); index++) {
      out.push(input.slice(index, index + size));
    }
    return out;
  }
  return [];
});
export const groupWith = dual(2, (self, isEquivalent) =>
  chop(self, (as) => {
    const h = headNonEmpty(as);
    const out = [h];
    let i = 1;
    while (i < as.length && isEquivalent(as[i], h)) {
      out.push(as[i]);
      i++;
    }
    return [out, as.slice(i)];
  }),
);
//= export group
export const groupBy = dual(2, (self, f) => {
  let out = {};
  for (const a of self) {
    const k = f(a);
    if (Internal.has(out, k)) {
      out[k] = [...out[k], a];
    } else {
      out[k] = [a];
    }
  }
  return out;
});
export const unionWith = dual(3, (self, that, isEquivalent) => {
  const a = fromIterable(self);
  const b = fromIterable(that);
  if (isReadonlyArrayNonEmpty(a)) {
    if (isReadonlyArrayNonEmpty(b)) {
      const out = [...a];
      for (const value of b) {
        if (!a.some((candidate) => isEquivalent(candidate, value))) {
          out.push(value);
        }
      }
      return out;
    }
    return a;
  }
  return b;
});
//= export union
//= export intersectionWith
export const intersection = dual(2, (self, that) => {
  const thatArray = fromIterable(that);
  return fromIterable(self).filter((value) =>
    thatArray.some((other) => Internal.equal(other, value)),
  );
});
//= export differenceWith
export const difference = dual(2, (self, that) => {
  const thatArray = fromIterable(that);
  return fromIterable(self).filter(
    (value) => !thatArray.some((other) => Internal.equal(other, value)),
  );
});
//= export empty
// The language's own `Array.of` makes a list of all it is given, and the library's of the
// first: with one value the two are the same, and with any other count it is not said which.
export const of = (...elements) => {
  if (elements.length !== 1) {
    return Internal.unread(
      "Array.of with other than one value: the language's and the library's differ",
    );
  }
  return elements;
};
//= export map
export const flatMap = dual(2, (self, f) => {
  const out = [];
  for (let i = 0; i < self.length; i++) {
    const inner = f(self[i], i);
    for (let j = 0; j < inner.length; j++) {
      out.push(inner[j]);
    }
  }
  return out;
});
//= export flatten
//= export getSomes
//= export getFailures
//= export getSuccesses
//= export filterMap
//= export filter
export const partition = dual(2, (self, f) => {
  const passes = [];
  const fails = [];
  let i = 0;
  for (const a of self) {
    const result = f(a, i);
    i++;
    if (Result.isSuccess(result)) {
      passes.push(result.success);
    } else {
      fails.push(result.failure);
    }
  }
  return [passes, fails];
});
//= export separate
//= export reduce
export const reduceRight = dual(3, (self, b, f) => {
  const input = fromIterable(self);
  let out = b;
  for (let i = input.length - 1; i >= 0; i--) {
    out = f(out, input[i], i);
  }
  return out;
});
//= export liftPredicate
//= export liftOption
//= export fromNullishOr
//= export liftNullishOr
//= export flatMapNullishOr
//= export liftResult
//= export every
//= export some
export const extend = dual(2, (self, f) => self.map((_, i) => f(self.slice(i))));
//= export min
//= export max
export const unfold = (b, f) => {
  const out = [];
  let next = b;
  let o = f(next);
  while (Option.isSome(o)) {
    out.push(o.value[0]);
    next = o.value[1];
    o = f(next);
  }
  return out;
};
//= export makeOrder
//= export makeEquivalence
export const forEach = dual(2, (self, f) => {
  const input = fromIterable(self);
  for (let i = 0; i < input.length; i++) {
    f(input[i], i);
  }
  return undefined;
});
export const dedupeWith = dual(2, (self, isEquivalent) => {
  const out = [];
  for (const r of fromIterable(self)) {
    let found = false;
    for (let i = 0; i < out.length; i++) {
      if (isEquivalent(r, out[i])) {
        found = true;
      }
    }
    if (!found) {
      out.push(r);
    }
  }
  return out;
});
export const dedupe = (self) => {
  const out = [];
  for (const value of fromIterable(self)) {
    let found = false;
    for (let i = 0; i < out.length; i++) {
      if (Internal.equal(out[i], value)) {
        found = true;
      }
    }
    if (!found) {
      out.push(value);
    }
  }
  return out;
};
//= export dedupeAdjacentWith
//= export dedupeAdjacent
//= export join
//= export mapAccum
//= export cartesianWith
//= export cartesian
export const Do = [{}];
export const bind = doNotation.bind(map, flatMap);
export const bindTo = doNotation.bindTo(map);
export const let_ = doNotation.let(map);
const combineConcat = (a, b) => a.concat(b);
const combineAllConcat = (collection) => {
  let out = [];
  for (const value of collection) {
    out = out.concat(value);
  }
  return out;
};
//= export getReadonlyReducerConcat
//= export makeReducerConcat
export const countBy = dual(2, (self, f) => {
  let count = 0;
  const as = fromIterable(self);
  for (let i = 0; i < as.length; i++) {
    if (f(as[i], i)) {
      count++;
    }
  }
  return count;
});
// The language's own `Array`, under the module's name for it.
export const Array = Internal.module("global:Array");

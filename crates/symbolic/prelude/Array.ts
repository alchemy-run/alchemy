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

export const make = (...elements) => elements;
export const makeBy = dual(2, (n, f) => {
  const max = normalizeNonEmpty(n);
  const out = [];
  for (let i = 0; i < max; i++) {
    out.push(f(i));
  }
  return out;
});
export const range = (start, end) =>
  start <= end ? makeBy(end - start + 1, (i) => start + i) : [start];
export const replicate = dual(2, (a, n) => makeBy(n, () => a));
export const fromIterable = (collection) =>
  isArray(collection) ? collection : Internal.list(collection);
export const ensure = (self) => (isArray(self) ? self : [self]);
export const fromRecord = Record.toEntries;
export const fromOption = Option.toArray;
export const match = dual(2, (self, { onEmpty, onNonEmpty }) =>
  isReadonlyArrayNonEmpty(self) ? onNonEmpty(self) : onEmpty(),
);
export const matchLeft = dual(2, (self, { onEmpty, onNonEmpty }) =>
  isReadonlyArrayNonEmpty(self) ? onNonEmpty(headNonEmpty(self), tailNonEmpty(self)) : onEmpty(),
);
export const matchRight = dual(2, (self, { onEmpty, onNonEmpty }) =>
  isReadonlyArrayNonEmpty(self) ? onNonEmpty(initNonEmpty(self), lastNonEmpty(self)) : onEmpty(),
);
export const prepend = dual(2, (self, head) => [head, ...self]);
export const prependAll = dual(2, (self, that) => fromIterable(that).concat(fromIterable(self)));
export const append = dual(2, (self, last) => [...self, last]);
export const appendAll = dual(2, (self, that) => fromIterable(self).concat(fromIterable(that)));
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
export const isArrayEmpty = (self) => self.length === 0;
export const isReadonlyArrayEmpty = isArrayEmpty;
export const isArrayNonEmpty = (self) => self.length > 0;
export const isReadonlyArrayNonEmpty = isArrayNonEmpty;
export const length = (self) => self.length;
export function isCanonicalArrayIndex(key) {
  const index = Internal.number(key);
  return (
    Internal.string(index) === key && Internal.isInteger(index) && index >= 0 && index < 4294967295
  );
}
export function isOutOfBounds(i, as) {
  return !isFinite(i) || i < 0 || i >= as.length;
}
export const get = dual(2, (self, index) => {
  const i = Math.floor(index);
  return isOutOfBounds(i, self) ? Option.none() : Option.some(self[i]);
});
export const getUnsafe = dual(2, (self, index) => {
  const i = Math.floor(index);
  if (isOutOfBounds(i, self)) {
    throw new Error("Index out of bounds");
  }
  return self[i];
});
export const unprepend = (self) => [headNonEmpty(self), tailNonEmpty(self)];
export const unappend = (self) => [initNonEmpty(self), lastNonEmpty(self)];
export const head = get(0);
export const headNonEmpty = getUnsafe(0);
export const last = (self) =>
  isReadonlyArrayNonEmpty(self) ? Option.some(lastNonEmpty(self)) : Option.none();
export const lastNonEmpty = (self) => self[self.length - 1];
export function tail(self) {
  const as = fromIterable(self);
  return isReadonlyArrayNonEmpty(as) ? Option.some(tailNonEmpty(as)) : Option.none();
}
export const tailNonEmpty = (self) => self.slice(1);
export function init(self) {
  const as = fromIterable(self);
  return isReadonlyArrayNonEmpty(as) ? Option.some(initNonEmpty(as)) : Option.none();
}
export const initNonEmpty = (self) => self.slice(0, -1);
const clampCount = (n, length) => Math.min(normalize(n), length);
export const take = dual(2, (self, n) => {
  const input = fromIterable(self);
  return input.slice(0, clampCount(n, input.length));
});
export const takeRight = dual(2, (self, n) => {
  const input = fromIterable(self);
  const i = clampCount(n, input.length);
  return i === 0 ? [] : input.slice(-i);
});
export const takeWhile = dual(2, (self, predicate) => {
  let i = 0;
  const out = [];
  for (const a of self) {
    if (!predicate(a, i)) {
      break;
    }
    out.push(a);
    i++;
  }
  return out;
});
export const takeWhileFilter = dual(2, (self, f) => {
  let i = 0;
  const out = [];
  for (const a of self) {
    const result = f(a, i);
    if (Result.isFailure(result)) {
      break;
    }
    out.push(result.success);
    i++;
  }
  return out;
});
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
export const span = dual(2, (self, predicate) => {
  const input = fromIterable(self);
  return splitAt(input, spanIndex(input, predicate));
});
export const drop = dual(2, (self, n) => {
  const input = fromIterable(self);
  return input.slice(clampCount(n, input.length), input.length);
});
export const dropRight = dual(2, (self, n) => {
  const input = fromIterable(self);
  return input.slice(0, input.length - clampCount(n, input.length));
});
export const dropWhile = dual(2, (self, predicate) => {
  const input = fromIterable(self);
  let i = 0;
  while (i < input.length) {
    if (!predicate(input[i], i)) {
      break;
    }
    i++;
  }
  return input.slice(i);
});
export const dropWhileFilter = dual(2, (self, f) => {
  const input = fromIterable(self);
  let i = 0;
  while (i < input.length) {
    if (Result.isFailure(f(input[i], i))) {
      break;
    }
    i++;
  }
  return input.slice(i);
});
export const findFirstIndex = dual(2, (self, predicate) => {
  let i = 0;
  for (const a of self) {
    if (predicate(a, i)) {
      return Option.some(i);
    }
    i++;
  }
  return Option.none();
});
export const findLastIndex = dual(2, (self, predicate) => {
  const input = fromIterable(self);
  for (let i = input.length - 1; i >= 0; i--) {
    if (predicate(input[i], i)) {
      return Option.some(i);
    }
  }
  return Option.none();
});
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
export const findFirstWithIndex = dual(2, (self, f) => {
  let i = 0;
  for (const a of self) {
    const o = f(a, i);
    if (typeof o === "boolean") {
      if (o) {
        return Option.some([a, i]);
      }
    } else {
      if (Option.isSome(o)) {
        return Option.some([o.value, i]);
      }
    }
    i++;
  }
  return Option.none();
});
export const findLast = dual(2, (self, f) => {
  const input = fromIterable(self);
  for (let i = input.length - 1; i >= 0; i--) {
    const a = input[i];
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
  }
  return Option.none();
});
export const insertAt = dual(3, (self, i, b) => {
  const out = fromIterable(self);
  const index = Math.floor(i);
  if (index !== out.length && isOutOfBounds(index, out)) {
    return Option.none();
  }
  return Option.some([...out.slice(0, index), b, ...out.slice(index)]);
});
export const replace = dual(3, (self, i, b) => modify(self, i, () => b));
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
export const sortBy = (...orders) => {
  const sortByAll = sort(Order.combineAll(orders));
  return (self) => {
    const input = fromIterable(self);
    if (isReadonlyArrayNonEmpty(input)) {
      return sortByAll(input);
    }
    return [];
  };
};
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
export const modifyHeadNonEmpty = dual(2, (self, f) => [
  f(headNonEmpty(self)),
  ...tailNonEmpty(self),
]);
export const setHeadNonEmpty = dual(2, (self, b) => modifyHeadNonEmpty(self, () => b));
export const modifyLastNonEmpty = dual(2, (self, f) =>
  append(initNonEmpty(self), f(lastNonEmpty(self))),
);
export const setLastNonEmpty = dual(2, (self, b) => modifyLastNonEmpty(self, () => b));
export const rotate = dual(2, (self, n) => {
  const input = fromIterable(self);
  if (isReadonlyArrayNonEmpty(input)) {
    const len = input.length;
    const m = Math.round(n) % len;
    if (isOutOfBounds(Math.abs(m), input) || m === 0) {
      return copy(input);
    }
    if (m < 0) {
      const [f, s] = splitAtNonEmpty(input, -m);
      return appendAll(s, f);
    } else {
      return rotate(input, m - len);
    }
  }
  return [];
});
export const containsWith = (isEquivalent) =>
  dual(2, (self, a) => {
    for (const i of self) {
      if (isEquivalent(a, i)) {
        return true;
      }
    }
    return false;
  });
export const contains = containsWith(Equal.asEquivalence());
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
export const splitWhere = dual(2, (self, predicate) => span(self, (a, i) => !predicate(a, i)));
export const copy = (self) => self.slice();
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
export const chunksOf = dual(2, (self, n) => {
  const input = fromIterable(self);
  if (isReadonlyArrayNonEmpty(input)) {
    return chop(input, splitAtNonEmpty(n));
  }
  return [];
});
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
export const group = groupWith(Equal.asEquivalence());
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
export const union = dual(2, (self, that) => {
  const a = fromIterable(self);
  const b = fromIterable(that);
  if (isReadonlyArrayNonEmpty(a)) {
    return isReadonlyArrayNonEmpty(b) ? dedupe(appendAll(a, b)) : a;
  }
  return b;
});
export const intersectionWith = (isEquivalent) => {
  const has = containsWith(isEquivalent);
  return dual(2, (self, that) => {
    const thatArray = fromIterable(that);
    return fromIterable(self).filter((a) => has(thatArray, a));
  });
};
export const intersection = dual(2, (self, that) => {
  const thatArray = fromIterable(that);
  return fromIterable(self).filter((value) =>
    thatArray.some((other) => Internal.equal(other, value)),
  );
});
export const differenceWith = (isEquivalent) => {
  const has = containsWith(isEquivalent);
  return dual(2, (self, that) => {
    const thatArray = fromIterable(that);
    return fromIterable(self).filter((a) => !has(thatArray, a));
  });
};
export const difference = dual(2, (self, that) => {
  const thatArray = fromIterable(that);
  return fromIterable(self).filter(
    (value) => !thatArray.some((other) => Internal.equal(other, value)),
  );
});
export const empty = () => [];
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
export const map = dual(2, (self, f) => self.map(f));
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
export const flatten = flatMap(identity);
export const getSomes = (self) => {
  const out = [];
  for (const a of self) {
    if (Option.isSome(a)) {
      out.push(a.value);
    }
  }
  return out;
};
export const getFailures = (self) => {
  const out = [];
  for (const a of self) {
    if (Result.isFailure(a)) {
      out.push(a.failure);
    }
  }
  return out;
};
export const getSuccesses = (self) => {
  const out = [];
  for (const a of self) {
    if (Result.isSuccess(a)) {
      out.push(a.success);
    }
  }
  return out;
};
export const filterMap = dual(2, (self, f) => {
  const as = fromIterable(self);
  const out = [];
  for (let i = 0; i < as.length; i++) {
    const result = f(as[i], i);
    if (Result.isSuccess(result)) {
      out.push(result.success);
    }
  }
  return out;
});
export const filter = dual(2, (self, predicate) => {
  const as = fromIterable(self);
  const out = [];
  for (let i = 0; i < as.length; i++) {
    if (predicate(as[i], i)) {
      out.push(as[i]);
    }
  }
  return out;
});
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
export const separate = partition(identity);
export const reduce = dual(3, (self, b, f) =>
  fromIterable(self).reduce((b, a, i) => f(b, a, i), b),
);
export const reduceRight = dual(3, (self, b, f) => {
  const input = fromIterable(self);
  let out = b;
  for (let i = input.length - 1; i >= 0; i--) {
    out = f(out, input[i], i);
  }
  return out;
});
export const liftPredicate = (predicate) => (b) => (predicate(b) ? [b] : []);
export const liftOption =
  (f) =>
  (...a) =>
    fromOption(f(...a));
export const fromNullishOr = (a) => (a == null ? empty() : [a]);
export const liftNullishOr =
  (f) =>
  (...a) =>
    fromNullishOr(f(...a));
export const flatMapNullishOr = dual(2, (self, f) => flatMap(self, (a) => fromNullishOr(f(a))));
export const liftResult =
  (f) =>
  (...a) => {
    const e = f(...a);
    return Result.isFailure(e) ? [] : [e.success];
  };
export const every = dual(2, (self, refinement) => self.every(refinement));
export const some = dual(2, (self, predicate) => self.some(predicate));
export const extend = dual(2, (self, f) => self.map((_, i) => f(self.slice(i))));
export const min = dual(2, (self, O) => self.reduce(Order.min(O)));
export const max = dual(2, (self, O) => self.reduce(Order.max(O)));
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
export const makeOrder = Order.Array;
export const makeEquivalence = Equivalence.Array;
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
export const dedupeAdjacentWith = dual(2, (self, isEquivalent) => {
  const out = [];
  let lastA = Option.none();
  for (const a of self) {
    if (Option.isNone(lastA) || !isEquivalent(a, lastA.value)) {
      out.push(a);
      lastA = Option.some(a);
    }
  }
  return out;
});
export const dedupeAdjacent = dedupeAdjacentWith(Equal.asEquivalence());
export const join = dual(2, (self, sep) => fromIterable(self).join(sep));
export const mapAccum = dual(3, (self, s, f) => {
  let i = 0;
  let s1 = s;
  const out = [];
  for (const a of self) {
    const r = f(s1, a, i);
    s1 = r[0];
    out.push(r[1]);
    i++;
  }
  return [s1, out];
});
export const cartesianWith = dual(3, (self, that, f) =>
  flatMap(self, (a) => map(that, (b) => f(a, b))),
);
export const cartesian = dual(2, (self, that) => cartesianWith(self, that, (a, b) => [a, b]));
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
export function getReadonlyReducerConcat() {
  return Reducer.make(combineConcat, [], combineAllConcat);
}
export function makeReducerConcat() {
  return Reducer.make(combineConcat, [], combineAllConcat);
}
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

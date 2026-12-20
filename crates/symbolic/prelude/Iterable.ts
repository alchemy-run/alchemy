import * as Equal from "./Equal.ts";
// effect/Iterable
//
// The library gives what it makes one item at a time, as it is asked. Here each is made
// whole, as a list held as something to loop over: what a loop, a spread or
// `Array.fromIterable` reads of it is the same. One that never ends is not followed.
import { dual } from "./Function.ts";
import * as O from "./Option.ts";
import * as R from "./Result.ts";

const normalize = (n) => (n > 0 ? Math.floor(n) : 0);
const normalizeNonEmpty = (n) => Math.max(1, normalize(n));
const lazy = (items) => Internal.make("Iterable", { $iterate: items });
const list = (self) => Internal.list(self);
const finite = (n, what) => {
  if (!(n - n === 0)) {
    return Internal.unread(`${what} that never ends`);
  }
  return n;
};

export const makeBy = (f, options) => {
  if (options?.length === undefined) {
    return Internal.unread("Iterable.makeBy with no length, which never ends");
  }
  const max = finite(normalizeNonEmpty(options.length), "Iterable.makeBy");
  const out = [];
  for (let i = 0; i < max; i++) {
    out.push(f(i));
  }
  return lazy(out);
};
export const range = (start, end) => {
  if (end === undefined) {
    return Internal.unread("Iterable.range with no end, which never ends");
  }
  return makeBy((i) => start + i, { length: start <= end ? end - start + 1 : 1 });
};
export const replicate = dual(2, (a, n) => makeBy(() => a, { length: n }));
export const repeat = dual(2, (self, n) => flatten(makeBy(() => self, { length: n })));
export const fromRecord = (self) => lazy(Object.keys(self).map((key) => [key, self[key]]));
export const prepend = dual(2, (self, head) => prependAll(self, [head]));
export const prependAll = dual(2, (self, that) => appendAll(that, self));
export const append = dual(2, (self, last) => appendAll(self, [last]));
export const appendAll = dual(2, (self, that) => lazy([...list(self), ...list(that)]));
export const scan = dual(3, (self, b, f) => {
  const out = [b];
  let acc = b;
  for (const a of list(self)) {
    acc = f(acc, a);
    out.push(acc);
  }
  return lazy(out);
});
export const isEmpty = (self) => list(self).length === 0;
export const size = (self) => list(self).length;
export const head = (self) => {
  const items = list(self);
  return items.length === 0 ? O.none() : O.some(items[0]);
};
export const headUnsafe = (self) => {
  const items = list(self);
  if (items.length === 0) throw new Error("headUnsafe: empty iterable");
  return items[0];
};
export const take = dual(2, (self, n) => lazy(list(self).slice(0, normalize(n))));
export const takeWhile = dual(2, (self, predicate) => {
  const out = [];
  let i = 0;
  for (const a of list(self)) {
    if (!predicate(a, i)) {
      break;
    }
    out.push(a);
    i++;
  }
  return lazy(out);
});
export const drop = dual(2, (self, n) => lazy(list(self).slice(normalize(n))));
export const findFirst = dual(2, (self, f) => {
  let i = 0;
  for (const a of list(self)) {
    const o = f(a, i);
    if (typeof o === "boolean") {
      if (o) {
        return O.some(a);
      }
    } else {
      if (O.isSome(o)) {
        return o;
      }
    }
    i++;
  }
  return O.none();
});
export const findLast = dual(2, (self, f) => {
  let i = 0;
  let last = O.none();
  for (const a of list(self)) {
    const o = f(a, i);
    if (typeof o === "boolean") {
      if (o) {
        last = O.some(a);
      }
    } else {
      if (O.isSome(o)) {
        last = o;
      }
    }
    i++;
  }
  return last;
});
export const zip = dual(2, (self, that) => zipWith(self, that, (a, b) => [a, b]));
export const zipWith = dual(3, (self, that, f) => {
  const as = list(self);
  const bs = list(that);
  const out = [];
  for (let i = 0; i < Math.min(as.length, bs.length); i++) {
    out.push(f(as[i], bs[i]));
  }
  return lazy(out);
});
export const intersperse = dual(2, (self, middle) => {
  const out = [];
  for (const a of list(self)) {
    if (out.length > 0) {
      out.push(middle);
    }
    out.push(a);
  }
  return lazy(out);
});
export const containsWith = (isEquivalent) =>
  dual(2, (self, a) => {
    for (const i of list(self)) {
      if (isEquivalent(a, i)) {
        return true;
      }
    }
    return false;
  });
export const contains = containsWith(Equal.asEquivalence());
export const chunksOf = dual(2, (self, n) => {
  const safeN = normalizeNonEmpty(n);
  const items = list(self);
  const out = [];
  for (let from = 0; from < items.length; from += safeN) {
    out.push(items.slice(from, from + safeN));
  }
  return lazy(out);
});
export const groupWith = dual(2, (self, isEquivalent) => {
  const items = list(self);
  const out = [];
  let i = 0;
  while (i < items.length) {
    const first = items[i];
    const chunk = [first];
    i++;
    while (i < items.length && isEquivalent(first, items[i])) {
      chunk.push(items[i]);
      i++;
    }
    out.push(chunk);
  }
  return lazy(out);
});
export const group = groupWith(Equal.asEquivalence());
export const groupBy = dual(2, (self, f) => {
  let out = {};
  for (const a of list(self)) {
    const k = f(a);
    if (Internal.has(out, k)) {
      out[k] = [...out[k], a];
    } else {
      out[k] = [a];
    }
  }
  return out;
});
export const empty = () => lazy([]);
export const of = (a) => [a];
export const map = dual(2, (self, f) => lazy(list(self).map((a, i) => f(a, i))));
export const flatMap = dual(2, (self, f) => flatten(map(self, f)));
export const flatten = (self) => {
  const out = [];
  for (const inner of list(self)) {
    for (const a of list(inner)) {
      out.push(a);
    }
  }
  return lazy(out);
};
export const filterMap = dual(2, (self, f) => {
  const out = [];
  let i = 0;
  for (const a of list(self)) {
    const next = f(a, i);
    i++;
    if (R.isSuccess(next)) {
      out.push(next.success);
    }
  }
  return lazy(out);
});
export const filterMapWhile = dual(2, (self, f) => {
  const out = [];
  let i = 0;
  for (const a of list(self)) {
    const next = f(a, i);
    i++;
    if (!R.isSuccess(next)) {
      break;
    }
    out.push(next.success);
  }
  return lazy(out);
});
export const getSomes = (self) =>
  lazy(
    list(self)
      .filter((a) => O.isSome(a))
      .map((a) => a.value),
  );
export const getFailures = (self) =>
  lazy(
    list(self)
      .filter((a) => R.isFailure(a))
      .map((a) => a.failure),
  );
export const getSuccesses = (self) =>
  lazy(
    list(self)
      .filter((a) => R.isSuccess(a))
      .map((a) => a.success),
  );
export const filter = dual(2, (self, predicate) =>
  lazy(list(self).filter((a, i) => predicate(a, i))),
);
export const flatMapNullishOr = dual(2, (self, f) =>
  filterMap(self, (a) => {
    const b = f(a);
    return b == null ? R.failVoid : R.succeed(b);
  }),
);
export const some = dual(2, (self, predicate) => {
  let i = 0;
  for (const a of list(self)) {
    if (predicate(a, i)) {
      return true;
    }
    i++;
  }
  return false;
});
export const unfold = (b, f) => {
  const out = [];
  let next = b;
  let ab = f(next);
  while (O.isSome(ab)) {
    out.push(ab.value[0]);
    next = ab.value[1];
    ab = f(next);
  }
  return lazy(out);
};
export const forEach = dual(2, (self, f) => {
  let i = 0;
  for (const a of list(self)) {
    f(a, i);
    i++;
  }
  return undefined;
});
export const reduce = dual(3, (self, b, f) => {
  let i = 0;
  let result = b;
  for (const n of list(self)) {
    result = f(result, n, i);
    i++;
  }
  return result;
});
export const dedupeAdjacentWith = dual(2, (self, isEquivalent) => {
  const out = [];
  let first = true;
  let last = undefined;
  for (const current of list(self)) {
    if (first || !isEquivalent(last, current)) {
      out.push(current);
      last = current;
      first = false;
    }
  }
  return lazy(out);
});
export const dedupeAdjacent = dedupeAdjacentWith(Equal.asEquivalence());
export const cartesianWith = dual(3, (self, that, f) => {
  const bs = list(that);
  const out = [];
  for (const a of list(self)) {
    for (const b of bs) {
      out.push(f(a, b));
    }
  }
  return lazy(out);
});
export const cartesian = dual(2, (self, that) => cartesianWith(self, that, (a, b) => [a, b]));
export const countBy = dual(2, (self, f) => {
  let count = 0;
  let i = 0;
  for (const a of list(self)) {
    if (f(a, i)) {
      count++;
    }
    i++;
  }
  return count;
});

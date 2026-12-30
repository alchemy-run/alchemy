import * as RA from "./Array.ts";
// effect/HashMap
//
// Values under keys, a key being the same as another by what it holds. The library keeps
// one as a tree in the order of its keys' hashes: here it is the pairs it holds, in no
// order code can read. What gives the same answer in any order is run, and what would
// read the order of more than one pair is said not to be.
import { dual, identity } from "./Function.ts";
import * as Option from "./Option.ts";
import * as Result from "./Result.ts";

const wrap = (pairs) =>
  Internal.make("HashMap", {
    size: pairs.length,
    $iterate: Internal.ordered(pairs),
    $unordered: true,
  });
// The pairs a hash map holds. Of what is none the library reads a field that is not
// there, which throws.
const pairsOf = (self) => {
  if (!isHashMap(self)) {
    throw new TypeError("Cannot read properties of undefined");
  }
  return self.$iterate;
};
// What is looped over where the order does not show in the answer: a hash map or a hash
// set gives what it holds, and anything else is looped over as it is.
const listed = (items) =>
  Internal.made(items) === "HashMap" || Internal.made(items) === "HashSet"
    ? items.$iterate
    : RA.fromIterable(items);
const indexOf = (pairs, key) => {
  for (let i = 0; i < pairs.length; i++) {
    if (Internal.equal(pairs[i][0], key)) return i;
  }
  return -1;
};
const put = (pairs, key, value) => {
  const at = indexOf(pairs, key);
  return at === -1
    ? [...pairs, [key, value]]
    : pairs.map((pair, i) => (i === at ? [key, value] : pair));
};
const putAll = (pairs, entries) => {
  let out = pairs;
  for (const [key, value] of entries) {
    out = put(out, key, value);
  }
  return out;
};
// What a loop over it would read: in an order that is not followed past one pair.
const unordered = (items) => Internal.make("Iterable", { $iterate: items, $unordered: true });
export const isHashMap = (u) => Internal.is(u, "HashMap");
const _empty = wrap([]);
export const empty = () => _empty;
export const make = (...entries) => fromIterable(entries);
export const fromIterable = (entries) => wrap(putAll([], listed(entries)));
export const isEmpty = (self) => self.size === 0;
export const get = dual(2, (self, key) => {
  const pairs = pairsOf(self);
  const at = indexOf(pairs, key);
  return at === -1 ? Option.none() : Option.some(pairs[at][1]);
});
export const getUnsafe = dual(2, (self, key) => {
  const result = get(self, key);
  if (Option.isSome(result)) {
    return result.value;
  }
  throw new Error(`HashMap.getUnsafe: key not found: ${key}`);
});
export const has = dual(2, (self, key) => indexOf(pairsOf(self), key) !== -1);
// What is asked of each pair is asked of every one: the library stops at the first that
// answers, and which is first is not followed.
export const hasBy = dual(2, (self, predicate) =>
  pairsOf(self)
    .map(([key, value]) => predicate(value, key))
    .some((found) => found),
);
export const set = dual(3, (self, key, value) => wrap(put(pairsOf(self), key, value)));
export const keys = (self) => unordered(pairsOf(self).map((pair) => pair[0]));
export const values = (self) => unordered(pairsOf(self).map((pair) => pair[1]));
export const toValues = (self) => RA.fromIterable(values(self));
export const entries = (self) => unordered(pairsOf(self));
export const toEntries = (self) => RA.fromIterable(entries(self));
export const size = (self) => self.size;
export const modifyAt = dual(3, (self, key, f) => {
  const current = get(self, key);
  const updated = f(current);
  if (Option.isNone(updated)) {
    return has(self, key) ? remove(self, key) : self;
  }
  return set(self, key, updated.value);
});
export const modify = dual(3, (self, key, f) => {
  return modifyAt(self, key, Option.map(f));
});
export const union = dual(2, (self, that) => wrap(putAll(pairsOf(self), listed(that))));
export const remove = dual(2, (self, key) => {
  const pairs = pairsOf(self);
  const at = indexOf(pairs, key);
  return at === -1 ? self : wrap(pairs.filter((_, i) => i !== at));
});
export const removeMany = dual(2, (self, keys) => {
  let result = self;
  for (const key of listed(keys)) {
    result = remove(result, key);
  }
  return result;
});
export const setMany = dual(2, (self, entries) => wrap(putAll(pairsOf(self), listed(entries))));
export const map = dual(2, (self, f) =>
  wrap(pairsOf(self).map(([key, value]) => [key, f(value, key)])),
);
export const flatMap = dual(2, (self, f) => {
  let out = [];
  for (const [key, value] of pairsOf(self)) {
    for (const [madeKey, madeValue] of pairsOf(f(value, key))) {
      const at = indexOf(out, madeKey);
      // The same key made twice holds what was made last, and which was last is not followed.
      if (at !== -1 && !Internal.equal(out[at][1], madeValue)) {
        return Internal.unread(
          "HashMap.flatMap that makes one key twice, of a hash map whose order is not followed",
        );
      }
      out = put(out, madeKey, madeValue);
    }
  }
  return wrap(out);
});
export const forEach = dual(2, (self, f) => {
  for (const [key, value] of pairsOf(self)) {
    f(value, key);
  }
  return undefined;
});
export const reduce = dual(3, (self, zero, f) => {
  let result = zero;
  for (const [key, value] of entries(self)) {
    result = f(result, value, key);
  }
  return result;
});
export const filter = dual(2, (self, f) =>
  wrap(pairsOf(self).filter(([key, value]) => f(value, key))),
);
export const compact = (self) => {
  let out = [];
  for (const [key, value] of pairsOf(self)) {
    if (Option.isSome(value)) {
      out = [...out, [key, value.value]];
    }
  }
  return wrap(out);
};
export const filterMap = dual(2, (self, f) => {
  let out = [];
  for (const [key, value] of pairsOf(self)) {
    const mapped = f(value, key);
    if (Result.isSuccess(mapped)) {
      out = [...out, [key, mapped.success]];
    }
  }
  return wrap(out);
});
export const findFirst = dual(2, (self, predicate) => {
  const found = pairsOf(self).filter(([key, value]) => predicate(value, key));
  if (found.length > 1) {
    return Internal.unread(
      "HashMap.findFirst where more than one pair is found, in an order that is not followed",
    );
  }
  return found.length === 0 ? Option.none() : Option.some(found[0]);
});
export const some = dual(2, (self, predicate) =>
  pairsOf(self)
    .map(([key, value]) => predicate(value, key))
    .some((found) => found),
);
export const every = dual(2, (self, predicate) =>
  pairsOf(self)
    .map(([key, value]) => predicate(value, key))
    .every((found) => found),
);

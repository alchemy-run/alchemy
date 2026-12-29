import * as RA from "./Array.ts";
// effect/Trie
//
// Values under texts, read in the order of the texts. The library keeps one as a tree of
// letters: here it is the pairs it holds, each a text and what is under it, in that
// order, which is all that code reads of it.
import { dual } from "./Function.ts";
import * as Option from "./Option.ts";
import * as Result from "./Result.ts";

const wrap = (pairs) => Internal.make("Trie", { $iterate: pairs });
const isTrie = (u) => Internal.is(u, "Trie");
// The pairs a trie holds. Of what is none the library reads a field that is not there.
const pairsOf = (self) => {
  if (!isTrie(self)) {
    throw new TypeError("Cannot read properties of undefined");
  }
  return self.$iterate;
};
// A text a value is kept under: the library reads one letter by letter, whatever it is given.
const keyed = (key) =>
  typeof key === "string" ? key : Internal.unread("a trie's key that is no text");
// What is only to loop over, as the library gives the keys and the values of a trie.
const lazy = (items) => Internal.make("Iterable", { $iterate: items });
const put = (pairs, key, value) => {
  const before = pairs.filter((pair) => pair[0] < key);
  const after = pairs.filter((pair) => pair[0] > key);
  return [...before, [key, value], ...after];
};
export const empty = () => wrap([]);
export const fromIterable = (entries) => {
  let trie = empty();
  for (const [key, value] of entries) {
    trie = insert(trie, key, value);
  }
  return trie;
};
export const make = (...entries) => {
  return fromIterable(entries);
};
export const insert = dual(3, (self, key, value) => wrap(put(pairsOf(self), keyed(key), value)));
export const size = (self) => pairsOf(self).length;
export const isEmpty = (self) => size(self) === 0;
export const keys = (self) => lazy(pairsOf(self).map((pair) => pair[0]));
export const values = (self) => lazy(pairsOf(self).map((pair) => pair[1]));
export const entries = (self) => lazy(pairsOf(self));
export const toEntries = (self) => RA.fromIterable(entries(self));
export const reduce = dual(3, (self, zero, f) => {
  let accumulator = zero;
  for (const entry of pairsOf(self)) {
    accumulator = f(accumulator, entry[1], entry[0]);
  }
  return accumulator;
});
export const map = dual(2, (self, f) =>
  reduce(self, empty(), (trie, value, key) => insert(trie, key, f(value, key))),
);
export const filter = dual(2, (self, f) =>
  reduce(self, empty(), (trie, value, key) => (f(value, key) ? insert(trie, key, value) : trie)),
);
export const filterMap = dual(2, (self, f) =>
  reduce(self, empty(), (trie, value, key) => {
    const result = f(value, key);
    return Result.isSuccess(result) ? insert(trie, key, result.success) : trie;
  }),
);
export const compact = (self) =>
  reduce(self, empty(), (trie, option, key) =>
    Option.isSome(option) ? insert(trie, key, option.value) : trie,
  );
export const forEach = dual(2, (self, f) =>
  reduce(self, undefined, (_, value, key) => f(value, key)),
);
const withPrefix = (self, prefix) =>
  pairsOf(self).filter((pair) => pair[0].startsWith(keyed(prefix)));
export const keysWithPrefix = dual(2, (self, prefix) =>
  lazy(withPrefix(self, prefix).map((pair) => pair[0])),
);
export const valuesWithPrefix = dual(2, (self, prefix) =>
  lazy(withPrefix(self, prefix).map((pair) => pair[1])),
);
export const entriesWithPrefix = dual(2, (self, prefix) => lazy(withPrefix(self, prefix)));
export const toEntriesWithPrefix = dual(2, (self, prefix) =>
  RA.fromIterable(entriesWithPrefix(self, prefix)),
);
export const get = dual(2, (self, key) => {
  const found = pairsOf(self).filter((pair) => pair[0] === keyed(key));
  return found.length === 0 ? Option.none() : Option.some(found[0][1]);
});
export const has = dual(2, (self, key) => Option.isSome(get(self, key)));
export const getUnsafe = dual(2, (self, key) => {
  const element = get(self, key);
  if (Option.isNone(element)) {
    throw new Error("Expected trie to contain key");
  }
  return element.value;
});
export const remove = dual(2, (self, key) =>
  has(self, key) ? wrap(pairsOf(self).filter((pair) => pair[0] !== key)) : self,
);
export const removeMany = dual(2, (self, keys) => {
  let trie = self;
  for (const key of keys) {
    trie = remove(key)(trie);
  }
  return trie;
});
export const insertMany = dual(2, (self, iter) => {
  let trie = self;
  for (const [key, value] of iter) {
    trie = insert(key, value)(trie);
  }
  return trie;
});
export const modify = dual(3, (self, key, f) =>
  has(self, key)
    ? wrap(pairsOf(self).map((pair) => (pair[0] === key ? [key, f(pair[1])] : pair)))
    : self,
);
// The longest text the trie holds that the one given starts with.
export const longestPrefixOf = dual(2, (self, key) => {
  const starts = pairsOf(self).filter((pair) => keyed(key).startsWith(pair[0]));
  return starts.length === 0 ? Option.none() : Option.some(starts[starts.length - 1]);
});

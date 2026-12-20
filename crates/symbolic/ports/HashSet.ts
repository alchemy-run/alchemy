import * as RA from "./Array.ts";
// effect/HashSet
//
// Values held once each, one being the same as another by what it holds, in no order code
// can read. What gives the same answer in any order is run, and what would read the order
// of more than one value is said not to be.
import { dual } from "./Function.ts";

const wrap = (items) =>
  Internal.make("HashSet", { $iterate: Internal.ordered(items), $unordered: true });
const itemsOf = (self) => {
  if (!isHashSet(self)) {
    throw new TypeError("Cannot read properties of undefined");
  }
  return self.$iterate;
};
const listed = (items) =>
  Internal.made(items) === "HashMap" || Internal.made(items) === "HashSet"
    ? items.$iterate
    : RA.fromIterable(items);
const holds = (items, value) => items.some((item) => Internal.equal(item, value));
const putAll = (items, values) => {
  let out = items;
  for (const value of values) {
    if (!holds(out, value)) {
      out = [...out, value];
    }
  }
  return out;
};
export const empty = () => wrap([]);
export const make = (...values) => fromIterable(values);
export const fromIterable = (values) => wrap(putAll([], listed(values)));
export const isHashSet = (u) => Internal.is(u, "HashSet");
export const add = dual(2, (self, value) =>
  holds(itemsOf(self), value) ? self : wrap([...itemsOf(self), value]),
);
export const has = dual(2, (self, value) => holds(itemsOf(self), value));
export const remove = dual(2, (self, value) =>
  holds(itemsOf(self), value)
    ? wrap(itemsOf(self).filter((item) => !Internal.equal(item, value)))
    : self,
);
export const size = (self) => itemsOf(self).length;
export const isEmpty = (self) => itemsOf(self).length === 0;
export const union = dual(2, (self, that) => wrap(putAll(itemsOf(self), listed(that))));
export const intersection = dual(2, (self, that) =>
  wrap(
    putAll(
      [],
      listed(self).filter((value) => has(that, value)),
    ),
  ),
);
export const difference = dual(2, (self, that) =>
  wrap(
    putAll(
      [],
      listed(self).filter((value) => !has(that, value)),
    ),
  ),
);
export const isSubset = dual(2, (self, that) => {
  for (const value of listed(self)) {
    if (!has(that, value)) {
      return false;
    }
  }
  return true;
});
export const map = dual(2, (self, f) =>
  wrap(
    putAll(
      [],
      listed(self).map((value) => f(value)),
    ),
  ),
);
export const filter = dual(2, (self, predicate) =>
  wrap(
    putAll(
      [],
      listed(self).filter((value) => predicate(value)),
    ),
  ),
);
// What is asked of each value is asked of every one: the library stops at the first that
// answers, and which is first is not followed.
export const some = dual(2, (self, predicate) =>
  listed(self)
    .map((value) => predicate(value))
    .some((found) => found),
);
export const every = dual(2, (self, predicate) =>
  listed(self)
    .map((value) => predicate(value))
    .every((found) => found),
);
export const reduce = dual(3, (self, zero, f) => {
  let result = zero;
  for (const value of self) {
    result = f(result, value);
  }
  return result;
});

// effect/Order
import { dual } from "./Function.ts";
import * as Reducer from "./Reducer.ts";

export function make(compare) {
  return (self, that) => {
    const one = Internal.identical(self, that);
    if (one === true) return 0;
    const out = compare(self, that);
    // Whether the two are one thing is not always followed: they are in the same place
    // either way where the order says so itself.
    if (one === undefined && out !== 0) {
      return Internal.unread(
        "an order of two things made that hold the same: whether they are one is not followed",
      );
    }
    return out;
  };
}
//= export String
export const Number = make((self, that) => {
  if (self !== self && that !== that) return 0;
  if (self !== self) return -1;
  if (that !== that) return 1;
  return self < that ? -1 : 1;
});
//= export Boolean
//= export BigInt
//= export flip
//= export combine
//= export alwaysEqual
export function combineAll(collection) {
  const orders = [...collection];
  return make((a1, a2) => {
    let out = 0;
    for (const O of orders) {
      out = O(a1, a2);
      if (out !== 0) {
        return out;
      }
    }
    return out;
  });
}
//= export mapInput
//= export Tuple
//= export Array
export function Struct(fields) {
  const keys = Object.keys(fields);
  return make((self, that) => {
    for (const key of keys) {
      const o = fields[key](self[key], that[key]);
      if (o !== 0) {
        return o;
      }
    }
    return 0;
  });
}
//= export isLessThan
//= export isGreaterThan
//= export isLessThanOrEqualTo
//= export isGreaterThanOrEqualTo
export const min = (O) =>
  dual(2, (self, that) =>
    Internal.identical(self, that) === true || O(self, that) < 1 ? self : that,
  );
export const max = (O) =>
  dual(2, (self, that) =>
    Internal.identical(self, that) === true || O(self, that) > -1 ? self : that,
  );
//= export clamp
//= export isBetween
//= export makeReducer

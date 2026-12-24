// effect/Equivalence
import { dual } from "./Function.ts";
import * as Reducer from "./Reducer.ts";

export const make = (isEquivalent) => (self, that) => {
  const one = Internal.identical(self, that);
  if (one === true) return true;
  const out = isEquivalent(self, that);
  if (out) return out;
  if (one === undefined) {
    return Internal.unread(
      "whether two things made that hold the same are one and the same, which is not followed",
    );
  }
  return out;
};
const isStrictEquivalent = (x, y) => {
  const one = Internal.identical(x, y);
  if (one === undefined) {
    return Internal.unread(
      "whether two things made that hold the same are one and the same, which is not followed",
    );
  }
  return one;
};
//= export strictEqual
//= export String
export const Number = make((self, that) => self !== self && that !== that);
//= export Boolean
//= export BigInt
//= export combine
export const combineAll = (collection) => {
  const equivalences = [...collection];
  return make((x, y) => {
    for (const equivalence of equivalences) {
      if (!equivalence(x, y)) {
        return false;
      }
    }
    return true;
  });
};
//= export mapInput
//= export Tuple
//= export Array
export function Struct(fields) {
  const keys = Object.keys(fields);
  return make((self, that) => {
    for (const key of keys) {
      if (!fields[key](self[key], that[key])) return false;
    }
    return true;
  });
}
export function Record(value) {
  return make((self, that) => {
    const selfKeys = Object.keys(self);
    const thatKeys = Object.keys(that);
    if (selfKeys.length !== thatKeys.length) return false;
    for (const key of selfKeys) {
      if (!Internal.has(that, key) || !value(self[key], that[key])) {
        return false;
      }
    }
    return true;
  });
}
//= export makeReducer

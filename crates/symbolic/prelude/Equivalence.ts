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
export const strictEqual = () => isStrictEquivalent;
export const String = isStrictEquivalent;
export const Number = make((self, that) => self !== self && that !== that);
export const Boolean = isStrictEquivalent;
export const BigInt = isStrictEquivalent;
export const combine = dual(2, (self, that) => make((x, y) => self(x, y) && that(x, y)));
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
export const mapInput = dual(2, (self, f) => make((x, y) => self(f(x), f(y))));
export function Tuple(elements) {
  return make((self, that) => {
    if (self.length !== that.length) {
      return false;
    }
    for (let i = 0; i < self.length; i++) {
      if (!elements[i](self[i], that[i])) {
        return false;
      }
    }
    return true;
  });
}
export function Array(item) {
  return make((self, that) => {
    if (self.length !== that.length) return false;
    for (let i = 0; i < self.length; i++) {
      if (!item(self[i], that[i])) return false;
    }
    return true;
  });
}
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
export function makeReducer() {
  return Reducer.make(combine, () => true, combineAll);
}

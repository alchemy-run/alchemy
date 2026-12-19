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
export const String = make((self, that) => (self < that ? -1 : 1));
export const Number = make((self, that) => {
  if (self !== self && that !== that) return 0;
  if (self !== self) return -1;
  if (that !== that) return 1;
  return self < that ? -1 : 1;
});
export const Boolean = make((self, that) => (self < that ? -1 : 1));
export const BigInt = make((self, that) => (self < that ? -1 : 1));
export function flip(O) {
  return make((self, that) => O(that, self));
}
export const combine = dual(2, (self, that) =>
  make((a1, a2) => {
    const out = self(a1, a2);
    if (out !== 0) {
      return out;
    }
    return that(a1, a2);
  }),
);
export function alwaysEqual() {
  return make(() => 0);
}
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
export const mapInput = dual(2, (self, f) => make((b1, b2) => self(f(b1), f(b2))));
export function Tuple(elements) {
  return make((self, that) => {
    const len = elements.length;
    for (let i = 0; i < len; i++) {
      const o = elements[i](self[i], that[i]);
      if (o !== 0) {
        return o;
      }
    }
    return 0;
  });
}
export function Array(O) {
  return make((self, that) => {
    const aLen = self.length;
    const bLen = that.length;
    const len = Math.min(aLen, bLen);
    for (let i = 0; i < len; i++) {
      const o = O(self[i], that[i]);
      if (o !== 0) {
        return o;
      }
    }
    return Number(aLen, bLen);
  });
}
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
export const isLessThan = (O) => dual(2, (self, that) => O(self, that) === -1);
export const isGreaterThan = (O) => dual(2, (self, that) => O(self, that) === 1);
export const isLessThanOrEqualTo = (O) => dual(2, (self, that) => O(self, that) !== 1);
export const isGreaterThanOrEqualTo = (O) => dual(2, (self, that) => O(self, that) !== -1);
export const min = (O) =>
  dual(2, (self, that) =>
    Internal.identical(self, that) === true || O(self, that) < 1 ? self : that,
  );
export const max = (O) =>
  dual(2, (self, that) =>
    Internal.identical(self, that) === true || O(self, that) > -1 ? self : that,
  );
export const clamp = (O) =>
  dual(2, (self, options) => min(O)(max(O)(self, options.minimum), options.maximum));
export const isBetween = (O) =>
  dual(
    2,
    (self, options) =>
      !isLessThan(O)(self, options.minimum) && !isGreaterThan(O)(self, options.maximum),
  );
export function makeReducer() {
  return Reducer.make(combine, () => 0, combineAll);
}

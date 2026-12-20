import * as Equ from "./Equivalence.ts";
// effect/Number
import { dual } from "./Function.ts";
import * as Option from "./Option.ts";
import * as order from "./Order.ts";
import * as Predicate from "./Predicate.ts";
import * as Reducer from "./Reducer.ts";

const isFinite = (n) => typeof n === "number" && n - n === 0;

export const Number = Internal.number;
export const isNumber = Predicate.isNumber;
export const sum = dual(2, (self, that) => self + that);
export const multiply = dual(2, (self, that) => self * that);
export const subtract = dual(2, (self, that) => self - that);
export const divide = dual(2, (self, that) =>
  that === 0 ? Option.none() : Option.some(self / that),
);
export const divideUnsafe = dual(2, (self, that) => {
  if (that === 0) {
    throw new RangeError("Division by zero");
  }
  return self / that;
});
export const increment = (n) => n + 1;
export const decrement = (n) => n - 1;
export const Order = order.Number;
export const Equivalence = Equ.Number;
export const isLessThan = order.isLessThan(Order);
export const isLessThanOrEqualTo = order.isLessThanOrEqualTo(Order);
export const isGreaterThan = order.isGreaterThan(Order);
export const isGreaterThanOrEqualTo = order.isGreaterThanOrEqualTo(Order);
export const between = order.isBetween(Order);
export const clamp = order.clamp(Order);
export const min = order.min(Order);
export const max = order.max(Order);
export const sign = (n) => Order(n, 0);
export const sumAll = (collection) => {
  let out = 0;
  for (const n of collection) {
    out += n;
  }
  return out;
};
export const multiplyAll = (collection) => {
  let out = 1;
  for (const n of collection) {
    if (n === 0) {
      return 0;
    }
    out *= n;
  }
  return out;
};
export const remainder = dual(2, (self, divisor) => {
  if (!isFinite(self) || !isFinite(divisor) || divisor === 0) {
    return NaN;
  }
  if (Internal.isInteger(self) && Internal.isInteger(divisor)) {
    return self % divisor;
  }
  return Internal.unread("Number.remainder of a number that is not whole");
});
export const nextPow2 = (n) => {
  if (!(n >= 1) || !isFinite(n)) {
    return Internal.unread("Number.nextPow2 of a number below one");
  }
  let pow = 1;
  while (pow < n) {
    pow *= 2;
  }
  return Math.max(pow, 2);
};
export const parse = (s) => {
  if (s === "NaN") {
    return Option.some(NaN);
  }
  if (s === "Infinity") {
    return Option.some(Infinity);
  }
  if (s === "-Infinity") {
    return Option.some(-Infinity);
  }
  if (s.trim() === "") {
    return Option.none();
  }
  const n = Internal.number(s);
  return n !== n ? Option.none() : Option.some(n);
};
export const round = dual(2, (self, precision) => {
  if (!Internal.isInteger(precision) || precision < 0 || precision > 15) {
    return Internal.unread(
      "Number.round to a count of digits that is not whole, or not from none to fifteen",
    );
  }
  let factor = 1;
  for (let i = 0; i < precision; i++) {
    factor *= 10;
  }
  return Math.round(self * factor) / factor;
});
export const ReducerSum = Reducer.make((a, b) => a + b, 0);
export const ReducerMultiply = Reducer.make(
  (a, b) => a * b,
  1,
  (collection) => {
    let acc = 1;
    for (const n of collection) {
      if (n === 0) return 0;
      acc *= n;
    }
    return acc;
  },
);
export const ReducerMax = Reducer.make((a, b) => Math.max(a, b), -Infinity);
export const ReducerMin = Reducer.make((a, b) => Math.min(a, b), Infinity);

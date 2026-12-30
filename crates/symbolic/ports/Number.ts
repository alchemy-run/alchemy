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
//= export sum
//= export multiply
//= export subtract
//= export divide
export const divideUnsafe = dual(2, (self, that) => {
  if (that === 0) {
    throw new RangeError("Division by zero");
  }
  return self / that;
});
//= export increment
//= export decrement
//= export Order
//= export Equivalence
//= export isLessThan
//= export isLessThanOrEqualTo
//= export isGreaterThan
//= export isGreaterThanOrEqualTo
//= export between
//= export clamp
//= export min
//= export max
//= export sign
//= export sumAll
//= export multiplyAll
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
  // A whole number already has no digits past the point; scaling it could overflow. Upstream
  // answers this for any whole precision, so it comes before the fifteen-digit limit.
  if (precision > 0 && Internal.isInteger(precision) && Internal.isInteger(self)) return self;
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
//= export ReducerSum
//= export ReducerMultiply
//= export ReducerMax
//= export ReducerMin

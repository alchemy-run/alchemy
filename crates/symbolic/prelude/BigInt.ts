import * as Combiner from "./Combiner.ts";
import * as Equ from "./Equivalence.ts";
// effect/BigInt
//
// Whole numbers of any size, up to what the engine holds of one: past that it is said.
import { dual } from "./Function.ts";
import * as Option from "./Option.ts";
import * as order from "./Order.ts";
import * as Predicate from "./Predicate.ts";
import * as Reducer from "./Reducer.ts";

export const BigInt = Internal.bigint;
export const isBigInt = Predicate.isBigInt;
export const sum = dual(2, (self, that) => self + that);
export const multiply = dual(2, (self, that) => self * that);
export const subtract = dual(2, (self, that) => self - that);
export const divide = dual(2, (self, that) =>
  that === 0n ? Option.none() : Option.some(self / that),
);
export const divideUnsafe = dual(2, (self, that) => self / that);
export const increment = (n) => n + 1n;
export const decrement = (n) => n - 1n;
export const Order = order.BigInt;
export const Equivalence = Equ.BigInt;
export const isLessThan = order.isLessThan(Order);
export const isLessThanOrEqualTo = order.isLessThanOrEqualTo(Order);
export const isGreaterThan = order.isGreaterThan(Order);
export const isGreaterThanOrEqualTo = order.isGreaterThanOrEqualTo(Order);
export const between = order.isBetween(Order);
export const clamp = order.clamp(Order);
export const min = order.min(Order);
export const max = order.max(Order);
export const sign = (n) => order.BigInt(n, 0n);
export const abs = (n) => (n < 0n ? -n : n);
export const gcd = dual(2, (self, that) => {
  let a = self;
  let b = that;
  while (b !== 0n) {
    const t = b;
    b = a % b;
    a = t;
  }
  return abs(a);
});
export const lcm = dual(2, (self, that) =>
  self === 0n || that === 0n ? 0n : abs((self * that) / gcd(self, that)),
);
export const sqrtUnsafe = (n) => {
  if (n < 0n) {
    throw new RangeError("Cannot take the square root of a negative number");
  }
  return rootFloor(n, 2);
};
export const sqrt = (n) =>
  isGreaterThanOrEqualTo(n, 0n) ? Option.some(sqrtUnsafe(n)) : Option.none();
// Whether a whole number above nought, to a power, is past another: multiplied out one
// step at a time, and asked before each step, so nothing bigger than the other is made.
const pastPower = (x, degree, most) => {
  let made = 1n;
  for (let i = 0; i < degree; i++) {
    if (made > most / x) return true;
    made = made * x;
  }
  return false;
};
// The biggest whole number whose power is not past the one given. The library comes to
// it by steps from a guess: there is one such number, and here it is found between two.
const rootFloor = (self, degree) => {
  if (self < 2n || degree === 1) {
    return self;
  }
  let bits = 0;
  for (let rest = self; rest > 0n; rest = rest / 2n) {
    bits++;
  }
  if (degree >= bits) {
    return 1n;
  }
  let low = 1n;
  let high = 2n;
  while (!pastPower(high, degree, self)) {
    low = high;
    high = high * 2n;
  }
  while (high - low > 1n) {
    const middle = (low + high) / 2n;
    if (pastPower(middle, degree, self)) {
      high = middle;
    } else {
      low = middle;
    }
  }
  return low;
};
export const nthRoot = dual(2, (self, degree) => {
  if (!Internal.isSafeInteger(degree) || degree < 1) {
    throw new RangeError(`Degree must be a positive safe integer, got ${degree}`);
  }
  if (self >= 0n) {
    return Option.some(rootFloor(self, degree));
  }
  return degree % 2 === 0 ? Option.none() : Option.some(-rootFloor(-self, degree));
});
export const nthRootUnsafe = dual(2, (self, degree) =>
  Option.getOrThrowWith(
    nthRoot(self, degree),
    () => new RangeError(`Cannot take an integer root of degree ${degree} of ${self}`),
  ),
);
export const sumAll = (collection) => {
  let out = 0n;
  for (const n of collection) {
    out += n;
  }
  return out;
};
export const multiplyAll = (collection) => {
  let out = 1n;
  for (const n of collection) {
    if (n === 0n) {
      return 0n;
    }
    out *= n;
  }
  return out;
};
export const toNumber = (b) => {
  if (b > 9007199254740991n || b < -9007199254740991n) {
    return Option.none();
  }
  return Option.some(Internal.number(b));
};
// `BigInt(text)` throws for a text that writes no whole number: here that is asked first.
export const fromString = (s) => {
  if (s.trim() === "") return Option.none();
  const made = Internal.whole(s);
  return made === undefined ? Option.none() : Option.some(made);
};
// `BigInt(number)` throws for one that is not whole, and for what is no number: here that
// is asked first.
export function fromNumber(n) {
  if (n > 9007199254740991 || n < -9007199254740991) {
    return Option.none();
  }
  if (typeof n === "number") {
    return Internal.isInteger(n) ? Option.some(Internal.bigint(n)) : Option.none();
  }
  if (typeof n === "string") {
    const made = Internal.whole(n);
    return made === undefined ? Option.none() : Option.some(made);
  }
  if (typeof n === "boolean" || typeof n === "bigint") {
    return Option.some(Internal.bigint(n));
  }
  if (n === undefined || n === null) {
    return Option.none();
  }
  return Internal.unread("BigInt of something made");
}
export const remainder = dual(2, (self, divisor) => self % divisor);
export const ReducerSum = Reducer.make((a, b) => a + b, 0n);
export const ReducerMultiply = Reducer.make(
  (a, b) => a * b,
  1n,
  (collection) => {
    let acc = 1n;
    for (const n of collection) {
      if (n === 0n) return 0n;
      acc *= n;
    }
    return acc;
  },
);
export const CombinerMax = Combiner.max(Order);
export const CombinerMin = Combiner.min(Order);

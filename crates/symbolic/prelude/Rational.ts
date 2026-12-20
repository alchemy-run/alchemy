import * as BigDecimal from "./BigDecimal.ts";
import * as BI from "./BigInt.ts";
import * as Equ from "./Equivalence.ts";
// effect/Rational
//
// A fraction of two whole numbers of any size, kept in lowest terms with what is below
// above nought. What the library does to the bits of a whole number is done here by
// multiplying and dividing by two.
import { dual } from "./Function.ts";
import * as Option from "./Option.ts";
import * as order from "./Order.ts";

const bigint0 = 0n;
const bigint1 = 1n;
const bigint2 = 2n;
const bigint10 = 10n;
const QUOTIENT_BITS = 64;
const MANTISSA_BITS = 53;
const MIN_SUBNORMAL_EXPONENT = -1074;
const isInt = (text) => {
  const digits = text[0] === "+" || text[0] === "-" ? text.slice(1) : text;
  if (digits.length === 0) return false;
  for (let i = 0; i < digits.length; i++) {
    if (!(digits[i] >= "0" && digits[i] <= "9")) return false;
  }
  return true;
};
const canonical = (numerator, denominator) => Internal.make("Rational", { numerator, denominator });
const reduce = (givenNumerator, givenDenominator) => {
  const numerator = givenDenominator < bigint0 ? -givenNumerator : givenNumerator;
  const denominator = givenDenominator < bigint0 ? -givenDenominator : givenDenominator;
  const divisor = BI.gcd(numerator, denominator);
  return canonical(numerator / divisor, denominator / divisor);
};
const sumCoprime = (n1, d1, n2, d2) => {
  const g = BI.gcd(d1, d2);
  if (g === bigint1) {
    return canonical(n1 * d2 + n2 * d1, d1 * d2);
  }
  const t = n1 * (d2 / g) + n2 * (d1 / g);
  const e = BI.gcd(t, g);
  return canonical(t / e, (d1 / g) * (d2 / e));
};
const multiplyCoprime = (n1, d1, n2, d2) => {
  const g1 = BI.gcd(n1, d2);
  const g2 = BI.gcd(n2, d1);
  return canonical((n1 / g1) * (n2 / g2), (d1 / g2) * (d2 / g1));
};
const zero = canonical(bigint0, bigint1);
const one = canonical(bigint1, bigint1);
export const isRational = (u) => Internal.is(u, "Rational");
export const make = (numerator, denominator) =>
  denominator === bigint0 ? Option.none() : Option.some(reduce(numerator, denominator));
export const makeUnsafe = (numerator, denominator) => {
  if (denominator === bigint0) {
    throw new RangeError("Denominator must be non-zero");
  }
  return reduce(numerator, denominator);
};
export const fromBigInt = (n) => canonical(n, bigint1);
export const fromBigDecimal = (n) => {
  const normalized = BigDecimal.normalize(n);
  return normalized.scale >= 0
    ? reduce(normalized.value, bigint10 ** Internal.bigint(normalized.scale))
    : canonical(normalized.value * bigint10 ** Internal.bigint(-normalized.scale), bigint1);
};
export const fromNumber = (n) => {
  if (!Internal.isFinite(n)) {
    return Option.none();
  }
  if (n === 0) {
    return Option.some(zero);
  }
  let scaled = n;
  let exponent = 0;
  while (!Internal.isInteger(scaled)) {
    scaled *= 2;
    exponent++;
  }
  return Option.some(reduce(Internal.bigint(scaled), bigint2 ** Internal.bigint(exponent)));
};
export const fromNumberUnsafe = (n) =>
  Option.getOrThrowWith(fromNumber(n), () => new RangeError(`Number must be finite, got ${n}`));
export const fromString = (s) => {
  // Digits with a sign before them or none, and the same again after a `/` or nothing.
  const parts = s.split("/");
  if (parts.length > 2 || !isInt(parts[0]) || (parts.length === 2 && !isInt(parts[1]))) {
    return Option.none();
  }
  return make(Internal.bigint(parts[0]), parts.length === 1 ? bigint1 : Internal.bigint(parts[1]));
};
export const fromStringUnsafe = (s) =>
  Option.getOrThrowWith(fromString(s), () => new Error(`Invalid rational string: ${s}`));
export const sum = dual(2, (self, that) =>
  sumCoprime(self.numerator, self.denominator, that.numerator, that.denominator),
);
export const sumAll = (collection) => {
  let out = zero;
  for (const n of collection) {
    out = sum(out, n);
  }
  return out;
};
export const subtract = dual(2, (self, that) =>
  sumCoprime(self.numerator, self.denominator, -that.numerator, that.denominator),
);
export const multiply = dual(2, (self, that) =>
  multiplyCoprime(self.numerator, self.denominator, that.numerator, that.denominator),
);
export const multiplyAll = (collection) => {
  let out = one;
  for (const n of collection) {
    if (n.numerator === bigint0) {
      return zero;
    }
    out = multiply(out, n);
  }
  return out;
};
export const divide = dual(2, (self, that) =>
  that.numerator === bigint0
    ? Option.none()
    : Option.some(
        that.numerator < bigint0
          ? multiplyCoprime(self.numerator, self.denominator, -that.denominator, -that.numerator)
          : multiplyCoprime(self.numerator, self.denominator, that.denominator, that.numerator),
      ),
);
export const divideUnsafe = dual(2, (self, that) =>
  Option.getOrThrowWith(divide(self, that), divisionByZero),
);
const divisionByZero = () => new RangeError("Division by zero");
export const pow = dual(2, (self, exponent) => {
  if (!Internal.isSafeInteger(exponent)) {
    throw new RangeError(`Exponent must be a safe integer, got ${exponent}`);
  }
  if (exponent === 0) {
    return Option.some(one);
  }
  if (exponent > 0) {
    const e = Internal.bigint(exponent);
    return Option.some(canonical(self.numerator ** e, self.denominator ** e));
  }
  if (self.numerator === bigint0) {
    return Option.none();
  }
  const e = Internal.bigint(-exponent);
  const numerator = self.numerator ** e;
  const denominator = self.denominator ** e;
  return Option.some(
    numerator < bigint0 ? canonical(-denominator, -numerator) : canonical(denominator, numerator),
  );
});
export const powUnsafe = dual(2, (self, exponent) =>
  Option.getOrThrowWith(pow(self, exponent), divisionByZero),
);
const exactRoot = (n, degree) =>
  Option.filter(
    BI.nthRoot(n, degree),
    (r) => (BI.abs(r) <= bigint1 ? r : r ** Internal.bigint(degree)) === n,
  );
export const nthRoot = dual(2, (self, degree) =>
  Option.flatMap(exactRoot(self.numerator, degree), (numerator) =>
    Option.map(exactRoot(self.denominator, degree), (denominator) =>
      canonical(numerator, denominator),
    ),
  ),
);
export const nthRootUnsafe = dual(2, (self, degree) =>
  Option.getOrThrowWith(
    nthRoot(self, degree),
    () => new RangeError(`Cannot take a rational root of degree ${degree} of ${format(self)}`),
  ),
);
export const negate = (n) => canonical(-n.numerator, n.denominator);
export const abs = (n) => (n.numerator < bigint0 ? negate(n) : n);
export const sign = (n) => (n.numerator === bigint0 ? 0 : n.numerator < bigint0 ? -1 : 1);
const compare = (self, that) => {
  const left = self.numerator * that.denominator;
  const right = that.numerator * self.denominator;
  return left < right ? -1 : left > right ? 1 : 0;
};
export const Order = order.make(compare);
export const Equivalence = Equ.make(
  (self, that) => self.numerator === that.numerator && self.denominator === that.denominator,
);
export const equals = dual(2, (self, that) => Equivalence(self, that));
export const isLessThan = order.isLessThan(Order);
export const isLessThanOrEqualTo = order.isLessThanOrEqualTo(Order);
export const isGreaterThan = order.isGreaterThan(Order);
export const isGreaterThanOrEqualTo = order.isGreaterThanOrEqualTo(Order);
export const between = order.isBetween(Order);
export const clamp = order.clamp(Order);
export const min = order.min(Order);
export const max = order.max(Order);
export const isZero = (n) => n.numerator === bigint0;
export const isNegative = (n) => n.numerator < bigint0;
export const isPositive = (n) => n.numerator > bigint0;
export const isInteger = (n) => n.denominator === bigint1;
export const format = (n) => `${n.numerator}/${n.denominator}`;
const bitLength = (n) => Internal.bits(n);
export const toNumberUnsafe = (n) => {
  if (n.numerator === bigint0) {
    return 0;
  }
  const negative = n.numerator < bigint0;
  let numerator = negative ? -n.numerator : n.numerator;
  let denominator = n.denominator;
  const shift = QUOTIENT_BITS + bitLength(denominator) - bitLength(numerator);
  // A whole number moved up by so many bits is it times two to that many, and one moved
  // down is it divided by the same: every one here is above nought.
  if (shift > 0) {
    numerator = numerator * bigint2 ** Internal.bigint(shift);
  } else if (shift < 0) {
    denominator = denominator * bigint2 ** Internal.bigint(-shift);
  }
  let quotient = numerator / denominator;
  if (quotient * denominator !== numerator && quotient % bigint2 === bigint0) {
    quotient += bigint1;
  }
  const exponent = Math.max(bitLength(quotient) - shift - MANTISSA_BITS, MIN_SUBNORMAL_EXPONENT);
  const drop = Internal.bigint(exponent + shift);
  let rounded = quotient / bigint2 ** drop;
  const remainder = quotient % bigint2 ** drop;
  const half = bigint2 ** (drop - bigint1);
  if (remainder > half || (remainder === half && rounded % bigint2 === bigint1)) {
    rounded += bigint1;
  }
  const magnitude = Internal.number(rounded) * Internal.twoTo(exponent);
  return negative ? -magnitude : magnitude;
};
export const toBigDecimal = dual(2, (self, options) => {
  const scale = options.scale;
  if (!Internal.isSafeInteger(scale)) {
    throw new RangeError(`Scale must be a safe integer, got ${scale}`);
  }
  let numerator = self.numerator;
  let denominator = self.denominator;
  if (scale >= 0) {
    numerator *= bigint10 ** Internal.bigint(scale);
  } else {
    denominator *= bigint10 ** Internal.bigint(-scale);
  }
  const quotient = numerator / denominator;
  const remainder = numerator - quotient * denominator;
  return BigDecimal.make(
    quotient + roundingAdjustment(quotient, remainder, denominator, options.mode),
    scale,
  );
});
const roundingAdjustment = (quotient, remainder, denominator, mode = "half-from-zero") => {
  if (remainder === bigint0) {
    return bigint0;
  }
  const negative = remainder < bigint0;
  const awayFromZero = negative ? -bigint1 : bigint1;
  switch (mode) {
    case "to-zero":
      return bigint0;
    case "from-zero":
      return awayFromZero;
    case "ceil":
      return negative ? bigint0 : bigint1;
    case "floor":
      return negative ? -bigint1 : bigint0;
  }
  const twiceRemainder = (negative ? -remainder : remainder) * bigint2;
  if (twiceRemainder < denominator) {
    return bigint0;
  }
  if (twiceRemainder > denominator) {
    return awayFromZero;
  }
  switch (mode) {
    case "half-ceil":
      return negative ? bigint0 : bigint1;
    case "half-floor":
      return negative ? -bigint1 : bigint0;
    case "half-to-zero":
      return bigint0;
    case "half-from-zero":
      return awayFromZero;
    case "half-even":
      return quotient % bigint2 === bigint0 ? bigint0 : awayFromZero;
    case "half-odd":
      return quotient % bigint2 === bigint0 ? awayFromZero : bigint0;
  }
};
//# sourceMappingURL=Rational.js.map

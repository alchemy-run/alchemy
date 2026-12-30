import * as Equ from "./Equivalence.ts";
// effect/BigDecimal
//
// A decimal number of any size: a whole number of any size, and how many of its digits are
// after the point. What the library reads with a pattern is read here letter by letter.
import { dual } from "./Function.ts";
import * as Option from "./Option.ts";
import * as order from "./Order.ts";

const DEFAULT_PRECISION = 100;
const MAX_SCALE = 10_000;
const MAX_SCALE_ALIGNMENT = 2 * MAX_SCALE;
const isDigit = (letter) => letter >= "0" && letter <= "9";
const allDigits = (text) => {
  for (let i = 0; i < text.length; i++) {
    if (!isDigit(text[i])) return false;
  }
  return true;
};
// Digits, with a sign before them or none.
const isFiniteInt = (text) => {
  const digits = text[0] === "+" || text[0] === "-" ? text.slice(1) : text;
  return digits.length > 0 && allDigits(digits);
};
// Where the first letter a function says yes to is, or -1.
const firstOf = (text, wanted) => {
  for (let i = 0; i < text.length; i++) {
    if (wanted(text[i])) return i;
  }
  return -1;
};
export const isBigDecimal = (u) => Internal.is(u, "BigDecimal");
export const make = (value, scale) => {
  if (!Internal.isSafeInteger(scale)) {
    throw new RangeError(`Scale must be a safe integer, got ${scale}`);
  }
  // The library takes what it is given for a whole number without asking.
  if (typeof value !== "bigint") {
    return Internal.unread("a decimal made of what is no whole number");
  }
  // Two are the same where they write the same number: with the noughts at the end gone.
  const [digits, places] = normalized(value, scale);
  return Internal.make("BigDecimal", { value, scale, $equal: [digits, places] });
};
const normalized = (value, scale) => {
  if (value === bigint0) return [bigint0, 0];
  const digits = `${value}`;
  const zeros = trailingZeros(digits);
  return [Internal.bigint(digits.slice(0, digits.length - zeros)), scale - zeros];
};
const makeNormalized = (value, scale) => make(value, scale);
//= export makeNormalizedUnsafe
const bigint0 = Internal.bigint(0);
const bigint1 = Internal.bigint(1);
const bigint_1 = Internal.bigint(-1);
const bigint2 = Internal.bigint(2);
const bigint5 = Internal.bigint(5);
const bigint_5 = Internal.bigint(-5);
const bigint10 = Internal.bigint(10);
const zero = makeNormalized(bigint0, 0);
const one = makeNormalizedUnsafe(bigint1, 0);
export const normalize = (self) => {
  if (self.value === bigint0) {
    return zero;
  }
  const [digits, places] = normalized(self.value, self.scale);
  return makeNormalized(digits, places);
};
const trailingZeros = (digits) => {
  let end = digits.length;
  while (digits[end - 1] === "0") end--;
  return digits.length - end;
};
const powerOfTen = (exponent) => {
  if (exponent > MAX_SCALE_ALIGNMENT) {
    throw new RangeError(
      `Scale alignment must not exceed ${MAX_SCALE_ALIGNMENT} digits, got ${exponent}`,
    );
  }
  return bigint10 ** Internal.bigint(exponent);
};
//= export scale
//= export sum
//= export sumAll
//= export multiply
//= export multiplyAll
//= export subtract
const divideWithPrecision = (givenNum, givenDen, givenScale, precision) => {
  const numNegative = givenNum < bigint0;
  const denNegative = givenDen < bigint0;
  const negateResult = numNegative !== denNegative;
  let num = numNegative ? -givenNum : givenNum;
  const den = denNegative ? -givenDen : givenDen;
  let scale = givenScale;
  while (num < den) {
    num *= bigint10;
    scale++;
  }
  let quotient = num / den;
  let remainder = num % den;
  if (remainder === bigint0) {
    return make(negateResult ? -quotient : quotient, scale);
  }
  let count = `${quotient}`.length;
  remainder *= bigint10;
  while (remainder !== bigint0 && count < precision) {
    const q = remainder / den;
    const r = remainder % den;
    quotient = quotient * bigint10 + q;
    remainder = r * bigint10;
    count++;
    scale++;
  }
  if (remainder !== bigint0) {
    quotient += roundTerminal(remainder / den);
  }
  return make(negateResult ? -quotient : quotient, scale);
};
export const roundTerminal = (n) => {
  const pos = n >= bigint0 ? 0 : 1;
  return Internal.number(`${n}`[pos]) < 5 ? bigint0 : bigint1;
};
//= export divide
//= export divideUnsafe
const MAX_COMPARISON_SCALE_ALIGNMENT = 100;
const compareBigInt = (self, that) => (self === that ? 0 : self < that ? -1 : 1);
const compareMagnitude = (self, that) => {
  const selfDigits = `${self.value < bigint0 ? -self.value : self.value}`;
  const thatDigits = `${that.value < bigint0 ? -that.value : that.value}`;
  const exponentDifference =
    Internal.bigint(selfDigits.length - thatDigits.length) -
    Internal.bigint(self.scale) +
    Internal.bigint(that.scale);
  if (exponentDifference !== bigint0) return exponentDifference < bigint0 ? -1 : 1;
  const length = Math.max(selfDigits.length, thatDigits.length);
  return order.String(selfDigits.padEnd(length, "0"), thatDigits.padEnd(length, "0"));
};
const compare = (self, that) => {
  if (self.scale === that.scale) return compareBigInt(self.value, that.value);
  const selfSign = sign(self);
  const thatSign = sign(that);
  if (selfSign !== thatSign) return selfSign < thatSign ? -1 : 1;
  if (selfSign === 0) return 0;
  const scaleDifference = self.scale - that.scale;
  const absoluteScaleDifference = Math.abs(scaleDifference);
  if (absoluteScaleDifference > MAX_COMPARISON_SCALE_ALIGNMENT) {
    return selfSign === -1 ? compareMagnitude(that, self) : compareMagnitude(self, that);
  }
  const powerOfTen = bigint10 ** Internal.bigint(absoluteScaleDifference);
  return scaleDifference > 0
    ? compareBigInt(self.value, that.value * powerOfTen)
    : compareBigInt(self.value * powerOfTen, that.value);
};
//= export Order
//= export isLessThan
//= export isLessThanOrEqualTo
//= export isGreaterThan
//= export isGreaterThanOrEqualTo
//= export between
//= export clamp
//= export min
//= export max
//= export sign
//= export abs
//= export negate
//= export remainder
//= export remainderUnsafe
//= export Equivalence
//= export equals
//= export fromBigInt
//= export fromNumberUnsafe
export const fromNumber = (n) => {
  if (!Internal.isFinite(n)) {
    return Option.none();
  }
  const string = `${n}`;
  if (string.includes("e")) {
    return fromString(string);
  }
  const [lead, trail = ""] = string.split(".");
  return Option.some(make(Internal.bigint(`${lead}${trail}`), trail.length));
};
export const fromString = (s) => {
  if (s === "") {
    return Option.some(zero);
  }
  let base;
  let exp;
  const seperator = firstOf(s, (letter) => letter === "e" || letter === "E");
  if (seperator !== -1) {
    const trail = s.slice(seperator + 1);
    base = s.slice(0, seperator);
    exp = Internal.number(trail);
    if (base === "" || !Internal.isSafeInteger(exp) || !isFiniteInt(trail)) {
      return Option.none();
    }
  } else {
    base = s;
    exp = 0;
  }
  let digits;
  let offset;
  const dot = base.indexOf(".");
  if (dot !== -1) {
    const lead = base.slice(0, dot);
    const trail = base.slice(dot + 1);
    if (!allDigits(trail)) {
      return Option.none();
    }
    digits = `${lead}${trail}`;
    offset = trail.length;
  } else {
    digits = base;
    offset = 0;
  }
  if (!isFiniteInt(digits)) {
    return Option.none();
  }
  const scale = offset - exp;
  const value = Internal.bigint(digits);
  const normalizedScale = value === bigint0 ? scale : scale - trailingZeros(digits);
  if (scale > MAX_SCALE || normalizedScale < -MAX_SCALE) {
    return Option.none();
  }
  return Option.some(make(value, scale));
};
//= export fromStringUnsafe
//= export format
//= export toExponential
export const toNumberUnsafe = (n) => Internal.number(format(n));
//= export isInteger
//= export isZero
//= export isNegative
//= export isPositive
const isBigDecimalArgs = (args) => isBigDecimal(args[0]);
//= export round
export const truncate = dual(isBigDecimalArgs, (self, scale = 0) => {
  if (self.scale <= scale) {
    return self;
  }
  return make(self.value / powerOfTen(self.scale - scale), scale);
});
//= export ceil
//= export digitAt
//= export floor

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
export const makeNormalizedUnsafe = (value, scale) => {
  if (value !== bigint0 && value % bigint10 === bigint0) {
    throw new RangeError("Value must be normalized");
  }
  return makeNormalized(value, scale);
};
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
export const scale = dual(2, (self, scale) => {
  if (scale > self.scale) {
    return make(self.value * powerOfTen(scale - self.scale), scale);
  }
  if (scale < self.scale) {
    return make(self.value / powerOfTen(self.scale - scale), scale);
  }
  return self;
});
export const sum = dual(2, (self, that) => {
  if (that.value === bigint0) {
    return self;
  }
  if (self.value === bigint0) {
    return that;
  }
  if (self.scale > that.scale) {
    return make(scale(that, self.scale).value + self.value, self.scale);
  }
  if (self.scale < that.scale) {
    return make(scale(self, that.scale).value + that.value, that.scale);
  }
  return make(self.value + that.value, self.scale);
});
export const sumAll = (collection) => {
  let out = zero;
  for (const n of collection) {
    out = sum(out, n);
  }
  return out;
};
export const multiply = dual(2, (self, that) => {
  if (that.value === bigint0 || self.value === bigint0) {
    return zero;
  }
  return make(self.value * that.value, self.scale + that.scale);
});
export const multiplyAll = (collection) => {
  let out = one;
  for (const n of collection) {
    if (n.value === bigint0) {
      return zero;
    }
    out = multiply(out, n);
  }
  return out;
};
export const subtract = dual(2, (self, that) => {
  if (that.value === bigint0) {
    return self;
  }
  if (self.value === bigint0) {
    return make(-that.value, that.scale);
  }
  if (self.scale > that.scale) {
    return make(self.value - scale(that, self.scale).value, self.scale);
  }
  if (self.scale < that.scale) {
    return make(scale(self, that.scale).value - that.value, that.scale);
  }
  return make(self.value - that.value, self.scale);
});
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
export const divide = dual(2, (self, that) => {
  if (that.value === bigint0) {
    return Option.none();
  }
  if (self.value === bigint0) {
    return Option.some(zero);
  }
  const scale = self.scale - that.scale;
  if (self.value === that.value) {
    return Option.some(make(bigint1, scale));
  }
  return Option.some(divideWithPrecision(self.value, that.value, scale, DEFAULT_PRECISION));
});
export const divideUnsafe = dual(2, (self, that) => {
  if (that.value === bigint0) {
    throw new RangeError("Division by zero");
  }
  if (self.value === bigint0) {
    return zero;
  }
  const scale = self.scale - that.scale;
  if (self.value === that.value) {
    return make(bigint1, scale);
  }
  return divideWithPrecision(self.value, that.value, scale, DEFAULT_PRECISION);
});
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
export const Order = order.make(compare);
export const isLessThan = order.isLessThan(Order);
export const isLessThanOrEqualTo = order.isLessThanOrEqualTo(Order);
export const isGreaterThan = order.isGreaterThan(Order);
export const isGreaterThanOrEqualTo = order.isGreaterThanOrEqualTo(Order);
export const between = order.isBetween(Order);
export const clamp = order.clamp(Order);
export const min = order.min(Order);
export const max = order.max(Order);
export const sign = (n) => (n.value === bigint0 ? 0 : n.value < bigint0 ? -1 : 1);
export const abs = (n) => (n.value < bigint0 ? make(-n.value, n.scale) : n);
export const negate = (n) => make(-n.value, n.scale);
export const remainder = dual(2, (self, divisor) => {
  if (divisor.value === bigint0) {
    return Option.none();
  }
  const max = Math.max(self.scale, divisor.scale);
  return Option.some(make(scale(self, max).value % scale(divisor, max).value, max));
});
export const remainderUnsafe = dual(2, (self, divisor) => {
  if (divisor.value === bigint0) {
    throw new RangeError("Division by zero");
  }
  const max = Math.max(self.scale, divisor.scale);
  return make(scale(self, max).value % scale(divisor, max).value, max);
});
export const Equivalence = Equ.make((self, that) => compare(self, that) === 0);
export const equals = dual(2, (self, that) => Equivalence(self, that));
export const fromBigInt = (n) => make(n, 0);
export const fromNumberUnsafe = (n) => {
  return Option.getOrThrowWith(
    fromNumber(n),
    () => new RangeError(`Number must be finite, got ${n}`),
  );
};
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
export const fromStringUnsafe = (s) => {
  return Option.getOrThrowWith(fromString(s), () => new Error(`Invalid numerical string: ${s}`));
};
export const format = (n) => {
  const normalized = normalize(n);
  if (Math.abs(normalized.scale) >= 16) {
    return toExponential(normalized);
  }
  const negative = normalized.value < bigint0;
  const absolute = `${negative ? -normalized.value : normalized.value}`;
  const digits =
    normalized.scale > 0
      ? absolute.padStart(normalized.scale + 1, "0")
      : absolute.padEnd(absolute.length - normalized.scale, "0");
  const point = digits.length - normalized.scale;
  const complete =
    normalized.scale > 0 ? `${digits.slice(0, point)}.${digits.slice(point)}` : digits;
  return negative ? `-${complete}` : complete;
};
export const toExponential = (n) => {
  if (isZero(n)) {
    return "0e+0";
  }
  const normalized = normalize(n);
  const digits = `${normalized.value}`;
  const point = normalized.value < bigint0 ? 2 : 1;
  const head = digits.slice(0, point);
  const tail = digits.slice(point);
  const exp = tail.length - normalized.scale;
  return `${head}${tail === "" ? "" : `.${tail}`}e${exp >= 0 ? "+" : ""}${exp}`;
};
export const toNumberUnsafe = (n) => Internal.number(format(n));
export const isInteger = (n) => normalize(n).scale <= 0;
export const isZero = (n) => n.value === bigint0;
export const isNegative = (n) => n.value < bigint0;
export const isPositive = (n) => n.value > bigint0;
const isBigDecimalArgs = (args) => isBigDecimal(args[0]);
export const round = dual(isBigDecimalArgs, (self, options) => {
  const mode = options?.mode ?? "half-from-zero";
  const scale = options?.scale ?? 0;
  if (self.scale <= scale) {
    return self;
  }
  switch (mode) {
    case "ceil":
      return ceil(self, scale);
    case "floor":
      return floor(self, scale);
    case "to-zero":
      return truncate(self, scale);
    case "from-zero":
      return isPositive(self) ? ceil(self, scale) : floor(self, scale);
    case "half-ceil":
      return floor(sum(self, make(bigint5, scale + 1)), scale);
    case "half-floor":
      return ceil(sum(self, make(bigint_5, scale + 1)), scale);
    case "half-to-zero":
      return isNegative(self)
        ? floor(sum(self, make(bigint5, scale + 1)), scale)
        : ceil(sum(self, make(bigint_5, scale + 1)), scale);
    case "half-from-zero":
      return isNegative(self)
        ? ceil(sum(self, make(bigint_5, scale + 1)), scale)
        : floor(sum(self, make(bigint5, scale + 1)), scale);
  }
  const halfCeil = floor(sum(self, make(bigint5, scale + 1)), scale);
  const halfFloor = ceil(sum(self, make(bigint_5, scale + 1)), scale);
  const digit = digitAt(halfCeil, scale);
  switch (mode) {
    case "half-even":
      return equals(halfCeil, halfFloor)
        ? halfCeil
        : digit % bigint2 === bigint0
          ? halfCeil
          : halfFloor;
    case "half-odd":
      return equals(halfCeil, halfFloor)
        ? halfCeil
        : digit % bigint2 === bigint0
          ? halfFloor
          : halfCeil;
  }
});
export const truncate = dual(isBigDecimalArgs, (self, scale = 0) => {
  if (self.scale <= scale) {
    return self;
  }
  return make(self.value / powerOfTen(self.scale - scale), scale);
});
export const ceil = dual(isBigDecimalArgs, (self, scale = 0) => {
  const truncated = truncate(self, scale);
  if (isPositive(self) && isLessThan(truncated, self)) {
    return sum(truncated, make(bigint1, scale));
  }
  return truncated;
});
export const digitAt = dual(2, (self, scale) => {
  if (self.scale < scale) {
    return bigint0;
  }
  const scaled = self.value / powerOfTen(self.scale - scale);
  return scaled % bigint10;
});
export const floor = dual(isBigDecimalArgs, (self, scale = 0) => {
  const truncated = truncate(self, scale);
  if (isNegative(self) && isGreaterThan(truncated, self)) {
    return sum(truncated, make(bigint_1, scale));
  }
  return truncated;
});

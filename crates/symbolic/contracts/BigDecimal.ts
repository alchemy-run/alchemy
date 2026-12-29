// effect/BigDecimal, as the prover reads it: a decimal is `value` over ten to the `scale`. A
// proof reads one as the exact number it is, with its scale beside it, so each function here
// is what it makes of those two. As effect does, arithmetic that would align two scales more
// than 20,000 apart throws.
import { make } from "effect/BigDecimal";
import { dual } from "effect/Function";

/** Ten to a power of nothing or more, squared by halves. */
const decimalTenTo = (power) => {
  if (power === 0) return 1n;
  if (!(power > 0) || power % 1 !== 0) throw new RangeError(`no power of ten of ${power}`);
  if (power > 20_000)
    throw new RangeError(`Scale alignment must not exceed 20000 digits, got ${power}`);
  const half = decimalTenTo((power - (power % 2)) / 2);
  return power % 2 === 0 ? half * half : half * half * 10n;
};
/** The value a decimal has written at a scale at least its own. */
const decimalAt = (self, scale) => self.value * decimalTenTo(scale - self.scale);
const decimalWhole = (a, b) => (a === b ? 0 : a < b ? -1 : 1);
const decimalSign = (self) => (self.value === 0n ? 0 : self.value < 0n ? -1 : 1);
/** Which of two decimals of one sign is the larger, by their digits and where they start. */
const decimalMagnitude = (self, that) => {
  const a = `${self.value < 0n ? -self.value : self.value}`;
  const b = `${that.value < 0n ? -that.value : that.value}`;
  const apart = a.length - b.length - self.scale + that.scale;
  if (apart !== 0) return apart < 0 ? -1 : 1;
  const length = a.length > b.length ? a.length : b.length;
  const x = a.padEnd(length, "0");
  const y = b.padEnd(length, "0");
  return x < y ? -1 : x > y ? 1 : 0;
};
const decimalCompare = (self, that) => {
  if (self.scale === that.scale) return decimalWhole(self.value, that.value);
  const mine = decimalSign(self);
  const theirs = decimalSign(that);
  if (mine !== theirs) return mine < theirs ? -1 : 1;
  if (mine === 0) return 0;
  const apart = self.scale > that.scale ? self.scale - that.scale : that.scale - self.scale;
  if (apart > 100) return mine === -1 ? decimalMagnitude(that, self) : decimalMagnitude(self, that);
  const scale = self.scale > that.scale ? self.scale : that.scale;
  return decimalWhole(decimalAt(self, scale), decimalAt(that, scale));
};

export const sum = dual(2, (self, that) =>
  that.value === 0n
    ? self
    : self.value === 0n
      ? that
      : self.scale >= that.scale
        ? make(self.value + decimalAt(that, self.scale), self.scale)
        : make(decimalAt(self, that.scale) + that.value, that.scale),
);
export const subtract = dual(2, (self, that) =>
  that.value === 0n
    ? self
    : self.value === 0n
      ? make(-that.value, that.scale)
      : self.scale >= that.scale
        ? make(self.value - decimalAt(that, self.scale), self.scale)
        : make(decimalAt(self, that.scale) - that.value, that.scale),
);
export const multiply = dual(2, (self, that) =>
  self.value === 0n || that.value === 0n
    ? make(0n, 0)
    : make(self.value * that.value, self.scale + that.scale),
);
export const negate = (self) => make(-self.value, self.scale);
export const abs = (self) => (self.value < 0n ? make(-self.value, self.scale) : self);
export const sign = (self) => (self.value === 0n ? 0 : self.value < 0n ? -1 : 1);
export const isZero = (self) => self.value === 0n;
export const isNegative = (self) => self.value < 0n;
export const isPositive = (self) => self.value > 0n;
// What effect builds of the order says a value is itself before it compares. Of anything
// made, comparing comes to the same, so only what is not made is asked.
const decimalSame = (self, that) => (self === null || typeof self !== "object") && self === that;
export const Order = (self, that) => (decimalSame(self, that) ? 0 : decimalCompare(self, that));
export const Equivalence = (self, that) =>
  decimalSame(self, that) || decimalCompare(self, that) === 0;
export const equals = dual(2, (self, that) => Equivalence(self, that));
export const isLessThan = dual(2, (self, that) => Order(self, that) === -1);
export const isLessThanOrEqualTo = dual(2, (self, that) => Order(self, that) !== 1);
export const isGreaterThan = dual(2, (self, that) => Order(self, that) === 1);
export const isGreaterThanOrEqualTo = dual(2, (self, that) => Order(self, that) !== -1);
export const min = dual(2, (self, that) =>
  decimalSame(self, that) || Order(self, that) < 1 ? self : that,
);
export const max = dual(2, (self, that) =>
  decimalSame(self, that) || Order(self, that) > -1 ? self : that,
);
export const clamp = dual(2, (self, options) => min(max(self, options.minimum), options.maximum));
export const between = dual(
  2,
  (self, options) => !isLessThan(self, options.minimum) && !isGreaterThan(self, options.maximum),
);

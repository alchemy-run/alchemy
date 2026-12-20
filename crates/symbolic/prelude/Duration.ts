import * as Combiner from "./Combiner.ts";
// effect/Duration
//
// A length of time: whole milliseconds, nanoseconds as a whole number of any size, or
// one of the two that have no end. What the library reads with a pattern (`"2 seconds"`,
// `"PT1H"`) is read here letter by letter, and what it catches a throw for is asked first.
import { dual, identity } from "./Function.ts";
import * as Option from "./Option.ts";
import * as order from "./Order.ts";
import * as Reducer from "./Reducer.ts";

const roundTiesAwayFromZero = (input) =>
  Internal.bigint(input < 0 ? -Math.round(-input) : Math.round(input));
const roundMillisToNanos = (millis) =>
  Internal.isInteger(millis)
    ? Internal.bigint(millis) * 1000000n
    : roundTiesAwayFromZero(millis * 1_000_000);
const fromNanosNumber = (nanos) =>
  make(Internal.isFinite(nanos) ? roundTiesAwayFromZero(nanos) : nanos);
const nanosToUnit = (nanos, divisor) => {
  const value = Internal.number(nanos);
  if (Internal.isFinite(value)) return value / divisor;
  const scale = Internal.bigint(divisor);
  return Internal.number(nanos / scale) + Internal.number(nanos % scale) / divisor;
};
const tenTo = (places) => {
  let made = 1n;
  for (let i = 0; i < places; i++) {
    made = made * 10n;
  }
  return made;
};
const parseNanos = (input, scale) => {
  const decimalIndex = input.indexOf(".");
  if (decimalIndex === -1) return Internal.bigint(input) * scale;
  const isNegative = input[0] === "-";
  const fractional = input.slice(decimalIndex + 1);
  const fractionalScale = tenTo(fractional.length);
  const scaled =
    (Internal.bigint(input.slice(isNegative ? 1 : 0, decimalIndex)) * fractionalScale +
      Internal.bigint(fractional)) *
    scale;
  return divideTiesAwayFromZero(isNegative ? -scaled : scaled, fractionalScale);
};
const divideTiesAwayFromZero = (numerator, denominator) => {
  const absolute = numerator < 0n ? -numerator : numerator;
  const rounded = absolute / denominator + ((absolute % denominator) * 2n >= denominator ? 1n : 0n);
  return numerator < 0n ? -rounded : rounded;
};
const fromMillisString = (input, scale) => {
  const millis = Internal.number(input) * scale;
  if (!Internal.isFinite(millis)) return make(millis);
  const nanos = parseNanos(input, Internal.bigint(scale) * 1000000n);
  return make(
    Internal.isInteger(millis) && Internal.bigint(millis) * 1000000n === nanos ? millis : nanos,
  );
};
const nanosToHrTime = (nanos) => {
  const sign = nanos < 0n ? -1n : 1n;
  const absolute = nanos < 0n ? -nanos : nanos;
  return [
    Internal.number(sign * (absolute / 1000000000n)),
    Internal.number(sign * (absolute % 1000000000n)),
  ];
};
const isDigit = (letter) => letter !== undefined && letter >= "0" && letter <= "9";
// Where the digits that start at a place end.
const digitsEnd = (input, from) => {
  let at = from;
  while (isDigit(input[at])) {
    at++;
  }
  return at;
};
// `"1.5 seconds"`: a number, blanks, and a unit. The number and the unit, or nothing.
const numberAndUnit = (input) => {
  const start = input[0] === "-" ? 1 : 0;
  let at = digitsEnd(input, start);
  if (at === start) return undefined;
  if (input[at] === ".") {
    const end = digitsEnd(input, at + 1);
    if (end === at + 1) return undefined;
    at = end;
  }
  const rest = input.slice(at);
  const unit = rest.trimStart();
  if (unit.length === rest.length) return undefined;
  return [input.slice(0, at), unit];
};
const isNumber = (input) => typeof input === "number";
// What something given as a length of time is: nothing where it is none.
const read = (input) => {
  switch (typeof input) {
    case "number":
      return millis(input);
    case "bigint":
      return nanos(input);
    case "string": {
      if (input === "Infinity") {
        return infinity;
      }
      if (input === "-Infinity") {
        return negativeInfinity;
      }
      const match = numberAndUnit(input);
      if (!match) break;
      const [valueStr, unit] = match;
      if (unit === "nano" || unit === "nanos") {
        return nanos(parseNanos(valueStr, 1n));
      }
      if (unit === "micro" || unit === "micros") {
        return nanos(parseNanos(valueStr, 1000n));
      }
      switch (unit) {
        case "milli":
        case "millis":
          return fromMillisString(valueStr, 1);
        case "second":
        case "seconds":
          return fromMillisString(valueStr, 1_000);
        case "minute":
        case "minutes":
          return fromMillisString(valueStr, 60_000);
        case "hour":
        case "hours":
          return fromMillisString(valueStr, 3_600_000);
        case "day":
        case "days":
          return fromMillisString(valueStr, 86_400_000);
        case "week":
        case "weeks":
          return fromMillisString(valueStr, 604_800_000);
      }
      break;
    }
    case "object": {
      if (input === null) break;
      if (isDuration(input)) return input;
      if (Internal.kind(input) === "array") {
        if (input.length !== 2 || !input.every(isNumber)) {
          return undefined;
        }
        if (Internal.isNaN(input[0]) || Internal.isNaN(input[1])) {
          return zero;
        }
        if (input[0] === -Infinity || input[1] === -Infinity) {
          return negativeInfinity;
        }
        if (input[0] === Infinity || input[1] === Infinity) {
          return infinity;
        }
        const all = input[0] * 1_000_000_000 + input[1];
        return Internal.isFinite(all) &&
          Internal.isInteger(input[0]) &&
          Internal.isInteger(input[1])
          ? make(Internal.bigint(input[0]) * 1000000000n + Internal.bigint(input[1]))
          : fromNanosNumber(all);
      }
      const obj = input;
      let total = 0;
      if (obj.weeks) total += obj.weeks * 604_800_000;
      if (obj.days) total += obj.days * 86_400_000;
      if (obj.hours) total += obj.hours * 3_600_000;
      if (obj.minutes) total += obj.minutes * 60_000;
      if (obj.seconds) total += obj.seconds * 1_000;
      if (obj.milliseconds) total += obj.milliseconds;
      if (!obj.microseconds && !obj.nanoseconds) {
        if (!Internal.isFinite(total)) return make(total);
        const exact = sumObjectNanos(obj);
        return exact === undefined || Internal.bigint(total) * 1000000n === exact
          ? make(total)
          : make(exact);
      }
      const all = total * 1_000_000 + (obj.microseconds ?? 0) * 1_000 + (obj.nanoseconds ?? 0);
      const exact = Internal.isFinite(all) ? sumObjectNanos(obj) : undefined;
      return exact === undefined ? fromNanosNumber(all) : make(exact);
    }
  }
  return undefined;
};
export const fromInputUnsafe = (input) => {
  const made = read(input);
  if (made === undefined) {
    throw new Error(`Invalid Input: ${input}`);
  }
  return made;
};
const isIntegerOrUnset = (n) => !n || Internal.isInteger(n);
const sumObjectNanos = (obj) => {
  if (
    !isIntegerOrUnset(obj.weeks) ||
    !isIntegerOrUnset(obj.days) ||
    !isIntegerOrUnset(obj.hours) ||
    !isIntegerOrUnset(obj.minutes) ||
    !isIntegerOrUnset(obj.seconds) ||
    !isIntegerOrUnset(obj.milliseconds) ||
    !isIntegerOrUnset(obj.microseconds) ||
    !isIntegerOrUnset(obj.nanoseconds)
  )
    return undefined;
  let nanos = 0n;
  if (obj.weeks) nanos += Internal.bigint(obj.weeks) * 604800000000000n;
  if (obj.days) nanos += Internal.bigint(obj.days) * 86400000000000n;
  if (obj.hours) nanos += Internal.bigint(obj.hours) * 3600000000000n;
  if (obj.minutes) nanos += Internal.bigint(obj.minutes) * 60000000000n;
  if (obj.seconds) nanos += Internal.bigint(obj.seconds) * 1000000000n;
  if (obj.milliseconds) nanos += Internal.bigint(obj.milliseconds) * 1000000n;
  if (obj.microseconds) nanos += Internal.bigint(obj.microseconds) * 1000n;
  if (obj.nanoseconds) nanos += Internal.bigint(obj.nanoseconds);
  return nanos;
};
export const fromInput = (input) => {
  const made = read(input);
  return made === undefined ? Option.none() : Option.some(made);
};
// What two lengths of time are the same by: the nanoseconds of one that ends, where they
// are few enough to count, and what it is otherwise.
const sameBy = (value) =>
  value._tag === "Nanos"
    ? value.nanos
    : value._tag === "Millis"
      ? Internal.isSafeInteger(value.millis)
        ? Internal.bigint(value.millis) * 1000000n
        : value.millis
      : value._tag;
const made = (value) => Internal.make("Duration", { value, $equal: sameBy(value) });
const make = (input) => {
  if (typeof input === "number") {
    if (Internal.isNaN(input) || input === 0) {
      return made({ _tag: "Millis", millis: 0 });
    } else if (!Internal.isFinite(input)) {
      return made(input > 0 ? { _tag: "Infinity" } : { _tag: "NegativeInfinity" });
    } else if (!Internal.isInteger(input)) {
      return made({ _tag: "Nanos", nanos: roundMillisToNanos(input) });
    } else {
      return made({ _tag: "Millis", millis: input });
    }
  } else if (input === 0n) {
    return made({ _tag: "Millis", millis: 0 });
  } else if (typeof input === "bigint") {
    return made({ _tag: "Nanos", nanos: input });
  }
  return Internal.unread("a length of time made of what is no number");
};
export const isDuration = (u) => Internal.is(u, "Duration");
export const isFinite = (self) =>
  self.value._tag !== "Infinity" && self.value._tag !== "NegativeInfinity";
export const isZero = (self) => {
  switch (self.value._tag) {
    case "Millis":
      return self.value.millis === 0;
    case "Nanos":
      return self.value.nanos === 0n;
    case "Infinity":
    case "NegativeInfinity":
      return false;
  }
};
export const isNegative = (self) => {
  switch (self.value._tag) {
    case "Millis":
      return self.value.millis < 0;
    case "Nanos":
      return self.value.nanos < 0n;
    case "NegativeInfinity":
      return true;
    case "Infinity":
      return false;
  }
};
export const isPositive = (self) => {
  switch (self.value._tag) {
    case "Millis":
      return self.value.millis > 0;
    case "Nanos":
      return self.value.nanos > 0n;
    case "Infinity":
      return true;
    case "NegativeInfinity":
      return false;
  }
};
export const abs = (self) => {
  switch (self.value._tag) {
    case "Infinity":
    case "NegativeInfinity":
      return infinity;
    case "Millis":
      return self.value.millis < 0 ? make(-self.value.millis) : self;
    case "Nanos":
      return self.value.nanos < 0n ? make(-self.value.nanos) : self;
  }
};
export const negate = (self) => {
  switch (self.value._tag) {
    case "Infinity":
      return negativeInfinity;
    case "NegativeInfinity":
      return infinity;
    case "Millis":
      return self.value.millis === 0 ? self : make(-self.value.millis);
    case "Nanos":
      return self.value.nanos === 0n ? self : make(-self.value.nanos);
  }
};
export const zero = make(0);
export const infinity = make(Infinity);
export const negativeInfinity = make(-Infinity);
export const nanos = (nanos) => make(nanos);
export const micros = (micros) => make(micros * 1000n);
export const millis = (millis) => make(millis);
export const seconds = (seconds) => make(seconds * 1000);
export const minutes = (minutes) => make(minutes * 60_000);
export const hours = (hours) => make(hours * 3_600_000);
export const days = (days) => make(days * 86_400_000);
export const weeks = (weeks) => make(weeks * 604_800_000);
export const toMicros = (self) =>
  match(fromInputUnsafe(self), {
    onMillis: (millis) => millis * 1_000,
    onNanos: (nanos) => nanosToUnit(nanos, 1_000),
    onInfinity: () => Infinity,
    onNegativeInfinity: () => -Infinity,
  });
export const toMillis = (self) =>
  match(fromInputUnsafe(self), {
    onMillis: identity,
    onNanos: (nanos) => nanosToUnit(nanos, 1_000_000),
    onInfinity: () => Infinity,
    onNegativeInfinity: () => -Infinity,
  });
export const toSeconds = (self) =>
  match(fromInputUnsafe(self), {
    onMillis: (millis) => millis / 1_000,
    onNanos: (nanos) => nanosToUnit(nanos, 1_000_000_000),
    onInfinity: () => Infinity,
    onNegativeInfinity: () => -Infinity,
  });
export const toMinutes = (self) =>
  match(fromInputUnsafe(self), {
    onMillis: (millis) => millis / 60_000,
    onNanos: (nanos) => nanosToUnit(nanos, 60_000_000_000),
    onInfinity: () => Infinity,
    onNegativeInfinity: () => -Infinity,
  });
export const toHours = (self) =>
  match(fromInputUnsafe(self), {
    onMillis: (millis) => millis / 3_600_000,
    onNanos: (nanos) => nanosToUnit(nanos, 3_600_000_000_000),
    onInfinity: () => Infinity,
    onNegativeInfinity: () => -Infinity,
  });
export const toDays = (self) =>
  match(fromInputUnsafe(self), {
    onMillis: (millis) => millis / 86_400_000,
    onNanos: (nanos) => nanosToUnit(nanos, 86_400_000_000_000),
    onInfinity: () => Infinity,
    onNegativeInfinity: () => -Infinity,
  });
export const toWeeks = (self) =>
  match(fromInputUnsafe(self), {
    onMillis: (millis) => millis / 604_800_000,
    onNanos: (nanos) => nanosToUnit(nanos, 604_800_000_000_000),
    onInfinity: () => Infinity,
    onNegativeInfinity: () => -Infinity,
  });
export const toNanosUnsafe = (input) => {
  const self = fromInputUnsafe(input);
  switch (self.value._tag) {
    case "Infinity":
    case "NegativeInfinity":
      throw new Error("Cannot convert infinite duration to nanos");
    case "Nanos":
      return self.value.nanos;
    case "Millis":
      return roundMillisToNanos(self.value.millis);
  }
};
export const toNanos = (input) => {
  const self = read(input);
  return self === undefined || !isFinite(self) ? Option.none() : Option.some(toNanosUnsafe(self));
};
export const toHrTime = (input) => {
  const self = fromInputUnsafe(input);
  switch (self.value._tag) {
    case "Infinity":
      return [Infinity, 0];
    case "NegativeInfinity":
      return [-Infinity, 0];
    case "Nanos":
      return nanosToHrTime(self.value.nanos);
    case "Millis":
      return nanosToHrTime(roundMillisToNanos(self.value.millis));
  }
};
export const match = dual(2, (self, options) => {
  switch (self.value._tag) {
    case "Millis":
      return options.onMillis(self.value.millis);
    case "Nanos":
      return options.onNanos(self.value.nanos);
    case "Infinity":
      return options.onInfinity();
    case "NegativeInfinity":
      return (options.onNegativeInfinity ?? options.onInfinity)();
  }
});
export const matchPair = dual(3, (self, that, options) => {
  if (
    self.value._tag === "Infinity" ||
    self.value._tag === "NegativeInfinity" ||
    that.value._tag === "Infinity" ||
    that.value._tag === "NegativeInfinity"
  )
    return options.onInfinity(self, that);
  if (self.value._tag === "Millis") {
    return that.value._tag === "Millis"
      ? options.onMillis(self.value.millis, that.value.millis)
      : options.onNanos(toNanosUnsafe(self), that.value.nanos);
  } else {
    return options.onNanos(self.value.nanos, toNanosUnsafe(that));
  }
});
export const Order = order.make((self, that) =>
  matchPair(self, that, {
    onMillis: (self, that) => (self < that ? -1 : self > that ? 1 : 0),
    onNanos: (self, that) => (self < that ? -1 : self > that ? 1 : 0),
    onInfinity: (self, that) => {
      if (self.value._tag === that.value._tag) return 0;
      if (self.value._tag === "Infinity") return 1;
      if (self.value._tag === "NegativeInfinity") return -1;
      if (that.value._tag === "Infinity") return -1;
      return 1;
    },
  }),
);
export const between = order.isBetween(Order);
export const Equivalence = (self, that) =>
  matchPair(self, that, {
    onMillis: (self, that) => self === that,
    onNanos: (self, that) => self === that,
    onInfinity: (self, that) => self.value._tag === that.value._tag,
  });
export const min = order.min(Order);
export const max = order.max(Order);
export const clamp = order.clamp(Order);
export const divide = dual(2, (self, by) => {
  if (!Internal.isFinite(by)) return Option.none();
  if (by === 0) return Option.none();
  return match(self, {
    onMillis: (millis) => Option.some(make(millis / by)),
    // `BigInt(by)` throws for a number that is not whole.
    onNanos: (nanos) =>
      Internal.isInteger(by) ? Option.some(make(nanos / Internal.bigint(by))) : Option.none(),
    onInfinity: () => Option.some(by > 0 ? infinity : negativeInfinity),
    onNegativeInfinity: () => Option.some(by > 0 ? negativeInfinity : infinity),
  });
});
export const divideUnsafe = dual(2, (self, by) => {
  if (!Internal.isFinite(by)) return zero;
  return match(self, {
    onMillis: (millis) => make(millis / by),
    onNanos: (nanos) => {
      if (by === 0) {
        if (nanos === 0n) return zero;
        const positiveNanos = nanos > 0n;
        const positiveZero = 1 / by > 0;
        return positiveNanos === positiveZero ? infinity : negativeInfinity;
      }
      return Internal.isInteger(by) ? make(nanos / Internal.bigint(by)) : zero;
    },
    onInfinity: () => (by > 0 ? infinity : by < 0 ? negativeInfinity : zero),
    onNegativeInfinity: () => (by > 0 ? negativeInfinity : by < 0 ? infinity : zero),
  });
});
export const times = dual(2, (self, times) =>
  match(self, {
    onMillis: (millis) => make(millis * times),
    onNanos: (nanos) => {
      if (Internal.isInteger(times)) return make(nanos * Internal.bigint(times));
      const nanosNumber = Internal.number(nanos);
      const scaled = nanosNumber * times;
      if (
        !Internal.isFinite(times) ||
        (Internal.isSafeInteger(nanosNumber) && Math.abs(scaled) <= 9007199254740991)
      ) {
        return fromNanosNumber(scaled);
      }
      let numerator = times;
      let denominator = 1n;
      while (!Internal.isInteger(numerator)) {
        numerator *= 2;
        denominator *= 2n;
      }
      return make(divideTiesAwayFromZero(nanos * Internal.bigint(numerator), denominator));
    },
    onInfinity: () => (times > 0 ? infinity : times < 0 ? negativeInfinity : zero),
    onNegativeInfinity: () => (times > 0 ? negativeInfinity : times < 0 ? infinity : zero),
  }),
);
export const subtract = dual(2, (self, that) =>
  matchPair(self, that, {
    onMillis: (self, that) => make(self - that),
    onNanos: (self, that) => make(self - that),
    onInfinity: (self, that) => {
      const s = self.value._tag;
      const t = that.value._tag;
      if (s === "Infinity") return t === "Infinity" ? zero : infinity;
      if (s === "NegativeInfinity") return t === "NegativeInfinity" ? zero : negativeInfinity;
      return t === "Infinity" ? negativeInfinity : infinity;
    },
  }),
);
export const sum = dual(2, (self, that) =>
  matchPair(self, that, {
    onMillis: (self, that) => make(self + that),
    onNanos: (self, that) => make(self + that),
    onInfinity: (self, that) => {
      const s = self.value._tag;
      const t = that.value._tag;
      if (s === "Infinity" && t === "NegativeInfinity") return zero;
      if (s === "NegativeInfinity" && t === "Infinity") return zero;
      if (s === "Infinity" || t === "Infinity") return infinity;
      if (s === "NegativeInfinity" || t === "NegativeInfinity") return negativeInfinity;
      return zero;
    },
  }),
);
export const isLessThan = order.isLessThan(Order);
export const isLessThanOrEqualTo = order.isLessThanOrEqualTo(Order);
export const isGreaterThan = order.isGreaterThan(Order);
export const isGreaterThanOrEqualTo = order.isGreaterThanOrEqualTo(Order);
export const equals = dual(2, (self, that) => Equivalence(self, that));
export const parts = (self) => {
  if (self.value._tag === "Infinity") {
    return {
      days: Infinity,
      hours: Infinity,
      minutes: Infinity,
      seconds: Infinity,
      millis: Infinity,
      nanos: Infinity,
    };
  }
  if (self.value._tag === "NegativeInfinity") {
    return {
      days: -Infinity,
      hours: -Infinity,
      minutes: -Infinity,
      seconds: -Infinity,
      millis: -Infinity,
      nanos: -Infinity,
    };
  }
  const n = toNanosUnsafe(self);
  const neg = n < 0n;
  const a = neg ? -n : n;
  const ms = a / 1000000n;
  const sec = ms / 1000n;
  const min = sec / 60n;
  const hr = min / 60n;
  const d = hr / 24n;
  const sign = neg ? -1 : 1;
  return {
    days: sign * Internal.number(d),
    hours: sign * Internal.number(hr % 24n),
    minutes: sign * Internal.number(min % 60n),
    seconds: sign * Internal.number(sec % 60n),
    millis: sign * Internal.number(ms % 1000n),
    nanos: sign * Internal.number(a % 1000000n),
  };
};
export const format = (self) => {
  if (self.value._tag === "Infinity") {
    return "Infinity";
  }
  if (self.value._tag === "NegativeInfinity") {
    return "-Infinity";
  }
  if (isZero(self)) {
    return "0";
  }
  if (isNegative(self)) {
    return "-" + format(abs(self));
  }
  const fragments = parts(self);
  const pieces = [];
  if (fragments.days !== 0) {
    pieces.push(`${fragments.days}d`);
  }
  if (fragments.hours !== 0) {
    pieces.push(`${fragments.hours}h`);
  }
  if (fragments.minutes !== 0) {
    pieces.push(`${fragments.minutes}m`);
  }
  if (fragments.seconds !== 0) {
    pieces.push(`${fragments.seconds}s`);
  }
  if (fragments.millis !== 0) {
    pieces.push(`${fragments.millis}ms`);
  }
  if (fragments.nanos !== 0) {
    pieces.push(`${fragments.nanos}ns`);
  }
  return pieces.join(" ");
};
// A text with the noughts at its end gone.
const noughtsOff = (text) => {
  let end = text.length;
  while (end > 0 && text[end - 1] === "0") {
    end--;
  }
  return text.slice(0, end);
};
export const formatIso = (self) => {
  if (!isFinite(self)) {
    return Option.none();
  }
  const n = toNanosUnsafe(self);
  const a = n < 0n ? -n : n;
  const days = a / 86400000000000n;
  const hours = (a % 86400000000000n) / 3600000000000n;
  const minutes = (a % 3600000000000n) / 60000000000n;
  const seconds = (a % 60000000000n) / 1000000000n;
  const fraction = a % 1000000000n;
  let time = "";
  if (hours !== 0n) time += `${hours}H`;
  if (minutes !== 0n) time += `${minutes}M`;
  if (fraction !== 0n) {
    time += `${seconds}.${noughtsOff(`${fraction}`.padStart(9, "0"))}S`;
  } else if (seconds !== 0n) {
    time += `${seconds}S`;
  }
  let out = n < 0n ? "-P" : "P";
  if (days !== 0n) out += `${days}D`;
  if (time !== "") out += `T${time}`;
  return Option.some(out === "P" ? "PT0S" : out);
};
// One part of a length of time written as ISO 8601 writes it, from a place: digits, then
// where a fraction may follow a `.` or a `,` and one to nine digits, then the letter that
// names the part. Where it ends, with what it wrote, or nothing where no such part is there.
const isoPart = (input, from, letter, fractional) => {
  const end = digitsEnd(input, from);
  if (end === from) return undefined;
  if (input[end] === letter) {
    return { end: end + 1, whole: input.slice(from, end), fraction: undefined };
  }
  if (!fractional || (input[end] !== "." && input[end] !== ",")) return undefined;
  const last = digitsEnd(input, end + 1);
  const places = last - end - 1;
  if (places < 1 || places > 9 || input[last] !== letter) return undefined;
  return { end: last + 1, whole: input.slice(from, end), fraction: input.slice(end + 1, last) };
};
const parseIsoComponent = (whole, fraction, scale) =>
  (whole === undefined ? 0n : Internal.bigint(whole) * scale) +
  (fraction === undefined ? 0n : Internal.bigint(fraction.padEnd(9, "0")) * (scale / 1000000000n));
export const fromIso = (input) => {
  let at = 0;
  const sign = input[0] === "+" || input[0] === "-" ? input[0] : undefined;
  if (sign !== undefined) at = 1;
  if (input[at] !== "P") return Option.none();
  at++;
  if (at === input.length) return Option.none();
  const w = isoPart(input, at, "W", false);
  if (w) at = w.end;
  const d = isoPart(input, at, "D", false);
  if (d) at = d.end;
  let h = undefined;
  let m = undefined;
  let s = undefined;
  if (input[at] === "T") {
    at++;
    if (at === input.length) return Option.none();
    h = isoPart(input, at, "H", true);
    if (h) at = h.end;
    m = isoPart(input, at, "M", true);
    if (m) at = m.end;
    s = isoPart(input, at, "S", true);
    if (s) at = s.end;
  }
  if (at !== input.length) return Option.none();
  const hf = h?.fraction;
  const mf = m?.fraction;
  if (
    (hf !== undefined && (m !== undefined || s !== undefined)) ||
    (mf !== undefined && s !== undefined)
  ) {
    return Option.none();
  }
  const total =
    parseIsoComponent(w?.whole, undefined, 604800000000000n) +
    parseIsoComponent(d?.whole, undefined, 86400000000000n) +
    parseIsoComponent(h?.whole, hf, 3600000000000n) +
    parseIsoComponent(m?.whole, mf, 60000000000n) +
    parseIsoComponent(s?.whole, s?.fraction, 1000000000n);
  const signed = sign === "-" ? -total : total;
  const ms = Internal.number(signed / 1000000n);
  return Option.some(
    signed % 1000000n === 0n && Internal.isSafeInteger(ms) ? millis(ms) : nanos(signed),
  );
};
export const ReducerSum = Reducer.make(sum, zero);
export const CombinerMax = Combiner.max(Order);
export const CombinerMin = Combiner.min(Order);

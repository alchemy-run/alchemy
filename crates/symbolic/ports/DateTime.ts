import * as Duration from "./Duration.ts";
import * as Effect from "./Effect.ts";
import * as Equ from "./Equivalence.ts";
// effect/DateTime
//
// A moment, as the milliseconds since 1970 it is at, in UTC or in a zone a fixed time
// from it. The library works on a moment through the language's `Date`: here a date is
// the number it holds, and what sets a part of one gives the number it holds after.
// A zone that is named (`Europe/London`) is read from the machine the code runs on, and
// so is the machine's own zone: neither is followed.
import { dual } from "./Function.ts";
import * as Option from "./Option.ts";
import * as order from "./Order.ts";

// What a `Date` at a time reads of itself, and the time one is at after a part is set.
const year = (t) => Internal.civil(t)[0];
const month = (t) => Internal.civil(t)[1];
const date = (t) => Internal.civil(t)[2];
const weekDay = (t) => Internal.civil(t)[7];
const setFullYear = (t, y, m, d) => {
  // Of a date that is none, the year is set as of the first moment there is.
  const [, , , h, mi, s, ms] = Internal.civil(t !== t ? 0 : t);
  return Internal.epoch(y, m, d, h, mi, s, ms);
};
const setMonth = (t, m, d) => {
  const [y, , , h, mi, s, ms] = Internal.civil(t);
  return Internal.epoch(y, m, d, h, mi, s, ms);
};
const setDate = (t, d) => {
  const [y, m, , h, mi, s, ms] = Internal.civil(t);
  return Internal.epoch(y, m, d, h, mi, s, ms);
};
const setHours = (t, h, mi, s, ms) => {
  const [y, m, d] = Internal.civil(t);
  return Internal.epoch(y, m, d, h, mi, s, ms);
};
const setMinutes = (t, mi, s, ms) => {
  const [y, m, d, h] = Internal.civil(t);
  return Internal.epoch(y, m, d, h, mi, s, ms);
};
const setSeconds = (t, s, ms) => {
  const [y, m, d, h, mi] = Internal.civil(t);
  return Internal.epoch(y, m, d, h, mi, s, ms);
};
const setMilliseconds = (t, ms) => {
  const [y, m, d, h, mi, s] = Internal.civil(t);
  return Internal.epoch(y, m, d, h, mi, s, ms);
};
const two = (n) => `${n}`.padStart(2, "0");
// `date.toISOString()`, which throws for a date that is none.
const iso = (t) => {
  if (t !== t) {
    throw new RangeError("Invalid time value");
  }
  const [y, m, d, h, mi, s, ms] = Internal.civil(t);
  const written =
    y >= 0 && y <= 9999
      ? `${y}`.padStart(4, "0")
      : `${y < 0 ? "-" : "+"}${`${Math.abs(y)}`.padStart(6, "0")}`;
  return `${written}-${two(m + 1)}-${two(d)}T${two(h)}:${two(mi)}:${two(s)}.${`${ms}`.padStart(3, "0")}Z`;
};

// Two moments are the same where they are at the same time, and no number is the same as
// another: a moment at none is the same as nothing but itself.
const sameBy = (n) => (n !== n ? () => n : n);
const makeUtc = (epochMillis) =>
  Internal.make("DateTime", {
    _tag: "Utc",
    epochMilliseconds: epochMillis,
    $equal: ["Utc", sameBy(epochMillis)],
  });
const makeZonedProto = (epochMillis, zone) => {
  if (!isTimeZoneOffset(zone)) {
    return Internal.unread("a time in a zone that is no fixed time from UTC");
  }
  return Internal.make("DateTime", {
    _tag: "Zoned",
    epochMilliseconds: epochMillis,
    zone,
    $equal: ["Zoned", sameBy(epochMillis), zone],
  });
};
export const isDateTime = (u) => Internal.is(u, "DateTime");
const isDateTimeArgs = (args) => isDateTime(args[0]);
export const isTimeZone = (u) => Internal.is(u, "TimeZone");
export const isTimeZoneOffset = (u) => isTimeZone(u) && u._tag === "Offset";
export const isTimeZoneNamed = (u) => isTimeZone(u) && u._tag === "Named";
export const isUtc = (self) => self._tag === "Utc";
export const isZoned = (self) => self._tag === "Zoned";
export const Equivalence = Equ.make((a, b) => a.epochMilliseconds === b.epochMilliseconds);
export const Order = order.make((self, that) =>
  self.epochMilliseconds < that.epochMilliseconds
    ? -1
    : self.epochMilliseconds > that.epochMilliseconds
      ? 1
      : 0,
);
export const clamp = order.clamp(Order);

const isDigits = (text, from, count) => {
  if (text.length < from + count) return false;
  for (let i = from; i < from + count; i++) {
    if (!(text[i] >= "0" && text[i] <= "9")) return false;
  }
  return true;
};
const daysIn = (y, m) => date(Internal.epoch(y, m, 0, 0, 0, 0, 0));
// The time a text writes, where it writes one as ISO 8601 does: a date, or a date and a
// time with a `Z` or the time it is from UTC after it, or nothing after it, which is UTC.
// The language reads other texts too, each engine its own way: those are not followed.
const written = (text) => {
  const no = () => Internal.unread("a date written another way than ISO 8601 writes one");
  if (!isDigits(text, 0, 4)) return no();
  const y = Internal.number(text.slice(0, 4));
  if (text.length === 4) return Internal.epoch(y, 0, 1, 0, 0, 0, 0);
  if (text[4] !== "-" || !isDigits(text, 5, 2)) return no();
  const m = Internal.number(text.slice(5, 7));
  if (m < 1 || m > 12) return no();
  if (text.length === 7) return Internal.epoch(y, m - 1, 1, 0, 0, 0, 0);
  if (text[7] !== "-" || !isDigits(text, 8, 2)) return no();
  const d = Internal.number(text.slice(8, 10));
  if (d < 1 || d > daysIn(y, m)) return no();
  if (text.length === 10) return Internal.epoch(y, m - 1, d, 0, 0, 0, 0);
  if (text[10] !== "T" || !isDigits(text, 11, 2) || text[13] !== ":" || !isDigits(text, 14, 2))
    return no();
  const h = Internal.number(text.slice(11, 13));
  const mi = Internal.number(text.slice(14, 16));
  if (h > 23 || mi > 59) return no();
  let at = 16;
  let s = 0;
  let ms = 0;
  if (text[at] === ":") {
    if (!isDigits(text, at + 1, 2)) return no();
    s = Internal.number(text.slice(at + 1, at + 3));
    if (s > 59) return no();
    at += 3;
    if (text[at] === ".") {
      if (!isDigits(text, at + 1, 3)) return no();
      ms = Internal.number(text.slice(at + 1, at + 4));
      at += 4;
    }
  }
  const utc = Internal.epoch(y, m - 1, d, h, mi, s, ms);
  if (at === text.length) return utc;
  if (text[at] === "Z") return at + 1 === text.length ? utc : no();
  if ((text[at] !== "+" && text[at] !== "-") || text.length !== at + 6) return no();
  if (!isDigits(text, at + 1, 2) || text[at + 3] !== ":" || !isDigits(text, at + 4, 2)) return no();
  const oh = Internal.number(text.slice(at + 1, at + 3));
  const om = Internal.number(text.slice(at + 4, at + 6));
  if (oh > 23 || om > 59) return no();
  return utc - (text[at] === "+" ? 1 : -1) * (oh * 60 + om) * 60 * 1000;
};
const setPartsOf = (given, parts) => {
  let t = given;
  if (parts.year !== undefined || parts.month !== undefined || parts.day !== undefined) {
    t = setFullYear(
      t,
      parts.year ?? year(t),
      parts.month !== undefined ? parts.month - 1 : month(t),
      parts.day ?? date(t),
    );
  }
  if (parts.weekDay !== undefined) {
    const diff = parts.weekDay - weekDay(t);
    t = setDate(t, date(t) + diff);
  }
  if (parts.hour !== undefined) {
    const [, , , , mi, s, ms] = Internal.civil(t);
    t = setHours(t, parts.hour, mi, s, ms);
  }
  if (parts.minute !== undefined) {
    const [, , , , , s, ms] = Internal.civil(t);
    t = setMinutes(t, parts.minute, s, ms);
  }
  if (parts.second !== undefined) {
    t = setSeconds(t, parts.second, Internal.civil(t)[6]);
  }
  if (parts.millisecond !== undefined) {
    t = setMilliseconds(t, parts.millisecond);
  }
  return t;
};
// The time something given as a moment is at: no number where it is none, which is
// where the library throws.
const timeOf = (input) => {
  if (typeof input === "object") {
    if (input === null) {
      return 0 / 0;
    }
    if (Internal.in(input, "epochMilliseconds")) {
      return typeof input.epochMilliseconds === "number"
        ? Internal.clip(input.epochMilliseconds)
        : Internal.unread("a date made of something that is no number");
    }
    return setPartsOf(0, input);
  } else if (typeof input === "string") {
    return written(input);
  }
  return typeof input === "number"
    ? Internal.clip(input)
    : Internal.unread("a date made of something that is no number, no text and no parts");
};
export const makeUnsafe = (input) => {
  if (isDateTime(input)) {
    return input;
  }
  const epochMillis = timeOf(input);
  if (epochMillis !== epochMillis) {
    throw new Error("Invalid date");
  }
  return makeUtc(epochMillis);
};
export const make = (input) => {
  if (isDateTime(input)) {
    return Option.some(input);
  }
  const epochMillis = timeOf(input);
  return epochMillis !== epochMillis ? Option.none() : Option.some(makeUtc(epochMillis));
};
export const fromEpochSeconds = (seconds) => makeUtc(seconds * 1000);
const minEpochMillis = -8640000000000000 + 12 * 60 * 60 * 1000;
const maxEpochMillis = 8640000000000000 - 14 * 60 * 60 * 1000;
// A moment in a zone, or nothing where the library throws.
const zoned = (input, options) => {
  let timeZoneOption = options?.timeZone;
  if (timeZoneOption === undefined && isDateTime(input) && isZoned(input)) {
    return input;
  }
  const made = make(input);
  if (Option.isNone(made)) return undefined;
  const self = made.value;
  if (self.epochMilliseconds < minEpochMillis || self.epochMilliseconds > maxEpochMillis) {
    return undefined;
  }
  if (
    timeZoneOption === undefined &&
    typeof input === "object" &&
    Internal.in(input, "timeZoneId")
  ) {
    timeZoneOption = input.timeZoneId;
  }
  let zone = undefined;
  if (timeZoneOption === undefined) {
    return Internal.unread("the zone of the machine the code runs on");
  } else if (isTimeZone(timeZoneOption)) {
    zone = timeZoneOption;
  } else if (typeof timeZoneOption === "number") {
    zone = zoneMakeOffset(timeZoneOption);
  } else {
    const parsedZone = zoneFromString(timeZoneOption);
    if (Option.isNone(parsedZone)) {
      return undefined;
    }
    zone = parsedZone.value;
  }
  if (options?.adjustForTimeZone !== true) {
    return makeZonedProto(self.epochMilliseconds, zone);
  }
  return makeZonedFromAdjusted(self.epochMilliseconds, zone);
};
export const makeZonedUnsafe = (input, options) => {
  const made = zoned(input, options);
  if (made === undefined) {
    throw new Error("Invalid date, or one past what a zone holds, or an invalid time zone");
  }
  return made;
};
export const makeZoned = (input, options) => {
  const made = zoned(input, options);
  return made === undefined ? Option.none() : Option.some(made);
};
const endsLine = (text) =>
  text.includes("\n") || text.includes("\r") || text.includes(" ") || text.includes(" ");
// `2024-01-01T00:00:00[+01:00]`: seventeen to thirty-five letters, then a zone between
// square brackets. The longest such start is the one taken.
export const makeZonedFromString = (input) => {
  if (input.endsWith("]")) {
    for (let length = Math.min(35, input.length - 3); length >= 17; length--) {
      const isoString = input.slice(0, length);
      const timeZone = input.slice(length + 1, input.length - 1);
      if (input[length] === "[" && !endsLine(isoString) && !endsLine(timeZone)) {
        return makeZoned(isoString, { timeZone });
      }
    }
  }
  const offset = parseOffset(input);
  return offset !== null ? makeZoned(input, { timeZone: offset }) : Option.none();
};
// The time now is the time the handler is run at: the engine gives it.
export const now = Effect.sync(() => makeUtc(Internal.now()));
export const toUtc = (self) => makeUtc(self.epochMilliseconds);
export const setZone = dual(isDateTimeArgs, (self, zone, options) =>
  options?.adjustForTimeZone === true
    ? makeZonedFromAdjusted(self.epochMilliseconds, zone)
    : makeZonedProto(self.epochMilliseconds, zone),
);
export const setZoneOffset = dual(isDateTimeArgs, (self, offset, options) =>
  setZone(self, zoneMakeOffset(offset), options),
);
export const zoneMakeOffset = (offset) =>
  Internal.make("TimeZone", { _tag: "Offset", offset, $equal: sameBy(offset) });
// A zone written as a time from UTC (`+01:00`, `GMT-0500`). One that is named is read
// from the machine.
export const zoneFromString = (zone) => {
  if (typeof zone !== "string") {
    return Internal.unread("a zone made of something that is no text");
  }
  const at = zone.startsWith("GMT") ? 3 : 0;
  if (zone[at] === "+" || zone[at] === "-") {
    const offset = parseOffset(zone, at);
    return offset === null ? Option.none() : Option.some(zoneMakeOffset(offset));
  }
  return Internal.unread("a zone that is named, which is read from the machine the code runs on");
};
export const zoneToString = (self) => {
  if (self._tag === "Offset") {
    return offsetToString(self.offset);
  }
  return self.id;
};
export const distance = dual(2, (self, other) =>
  Duration.millis(toEpochMillis(other) - toEpochMillis(self)),
);
export const min = order.min(Order);
export const max = order.max(Order);
export const isGreaterThan = order.isGreaterThan(Order);
export const isGreaterThanOrEqualTo = order.isGreaterThanOrEqualTo(Order);
export const isLessThan = order.isLessThan(Order);
export const isLessThanOrEqualTo = order.isLessThanOrEqualTo(Order);
export const between = order.isBetween(Order);
export const isFuture = (self) => Effect.map(now, isLessThan(self));
export const isPast = (self) => Effect.map(now, isGreaterThan(self));
// The time the `Date` the library makes of a moment holds: the moment's own in UTC, and
// in a zone the time a clock there shows.
const dateOf = (self) => {
  if (self._tag === "Utc") {
    return Internal.clip(self.epochMilliseconds);
  }
  return Internal.clip(self.epochMilliseconds + self.zone.offset);
};
export const zonedOffset = (self) => {
  return dateOf(self) - toEpochMillis(self);
};
const offsetToString = (offset) => {
  const abs = Math.abs(offset);
  let hours = Math.floor(abs / (60 * 60 * 1000));
  let minutes = Math.round((abs % (60 * 60 * 1000)) / (60 * 1000));
  if (minutes === 60) {
    hours += 1;
    minutes = 0;
  }
  return `${offset < 0 ? "-" : "+"}${two(hours)}:${two(minutes)}`;
};
export const zonedOffsetIso = (self) => offsetToString(zonedOffset(self));
export const toEpochMillis = (self) => self.epochMilliseconds;
export const toEpochSeconds = (self) => Math.floor(self.epochMilliseconds / 1000);
export const removeTime = (self) => makeUtc(setHours(dateOf(self), 0, 0, 0, 0));
const dateToParts = (t) => {
  const [y, m, d, h, mi, s, ms, wd] = Internal.civil(t);
  return {
    millisecond: ms,
    second: s,
    minute: mi,
    hour: h,
    day: d,
    weekDay: wd,
    month: m + 1,
    year: y,
  };
};
export const toParts = (self) => {
  if (self._tag === "Utc") {
    return toPartsUtc(self);
  }
  return dateToParts(dateOf(self));
};
export const toPartsUtc = (self) => dateToParts(Internal.clip(self.epochMilliseconds));
export const getPartUtc = dual(2, (self, part) => toPartsUtc(self)[part]);
export const getPart = dual(2, (self, part) => toParts(self)[part]);
export const setParts = dual(2, (self, parts) => mutating(self, (t) => setPartsOf(t, parts)));
export const setPartsUtc = dual(2, (self, parts) => mutatingUtc(self, (t) => setPartsOf(t, parts)));
// A moment in a zone, of the time a clock there shows.
const makeZonedFromAdjusted = (adjustedMillis, zone) => {
  if (!isTimeZoneOffset(zone)) {
    return Internal.unread("a time in a zone that is no fixed time from UTC");
  }
  return makeZonedProto(adjustedMillis - zone.offset, zone);
};
// A sign, hours from 00 to 23, a colon or none, and minutes from 00 to 59, at the end of a
// text. Given `at`, the sign has to be there: the offset is the whole of what follows it.
const parseOffset = (offset, at) => {
  const n = offset.length;
  const from = offset[n - 3] === ":" ? n - 6 : n - 5;
  const minutes = n - 2;
  if (from < 0 || (at !== undefined && from !== at)) return null;
  if (offset[from] !== "+" && offset[from] !== "-") return null;
  if (!isDigits(offset, from + 1, 2) || !isDigits(offset, minutes, 2)) return null;
  const hours = Internal.number(offset.slice(from + 1, from + 3));
  const mins = Internal.number(offset.slice(minutes));
  if (hours > 23 || mins > 59) return null;
  return (offset[from] === "+" ? 1 : -1) * (hours * 60 + mins) * 60 * 1000;
};
// What the library does to the `Date` of a moment, done to the time it holds.
const mutating = (self, f) => {
  if (self._tag === "Utc") {
    return makeUtc(f(dateOf(self)));
  }
  return makeZonedFromAdjusted(f(dateOf(self)), self.zone);
};
const mutatingUtc = (self, f) => mapEpochMillis(self, (millis) => f(Internal.clip(millis)));
export const mapEpochMillis = dual(2, (self, f) => {
  const millis = f(toEpochMillis(self));
  return self._tag === "Utc" ? makeUtc(millis) : makeZonedProto(millis, self.zone);
});
export const match = dual(2, (self, options) =>
  self._tag === "Utc" ? options.onUtc(self) : options.onZoned(self),
);
export const addDuration = dual(2, (self, duration) =>
  mapEpochMillis(self, (millis) => millis + Duration.toMillis(Duration.fromInputUnsafe(duration))),
);
export const subtractDuration = dual(2, (self, duration) =>
  mapEpochMillis(self, (millis) => millis - Duration.toMillis(Duration.fromInputUnsafe(duration))),
);
export const add = dual(2, (self, parts) => {
  const shifted = mutatingUtc(self, (given) => {
    let t = given;
    if (parts.milliseconds) {
      t = Internal.clip(t + parts.milliseconds);
    }
    if (parts.seconds) {
      t = Internal.clip(t + parts.seconds * 1000);
    }
    if (parts.minutes) {
      t = Internal.clip(t + parts.minutes * 60 * 1000);
    }
    if (parts.hours) {
      t = Internal.clip(t + parts.hours * 60 * 60 * 1000);
    }
    return t;
  });
  if (!parts.days && !parts.weeks && !parts.months && !parts.years) {
    return shifted;
  }
  return mutating(shifted, (given) => {
    let t = given;
    // Years and months share one clamp, so days and weeks are added to a valid date.
    if (parts.years || parts.months) {
      const day = date(t);
      t = setFullYear(t, year(t) + (parts.years || 0), month(t) + (parts.months || 0) + 1, 0);
      if (day < date(t)) {
        t = setDate(t, day);
      }
    }
    if (parts.weeks) {
      t = setDate(t, date(t) + parts.weeks * 7);
    }
    if (parts.days) {
      t = setDate(t, date(t) + parts.days);
    }
    return t;
  });
});
export const subtract = dual(2, (self, parts) => {
  let newParts = {};
  for (const key of Object.keys(parts)) {
    newParts[key] = -1 * parts[key];
  }
  return add(self, newParts);
});
const startOfDate = (t, part, options) => {
  switch (part) {
    case "second":
      return setMilliseconds(t, 0);
    case "minute":
      return setSeconds(t, 0, 0);
    case "hour":
      return setMinutes(t, 0, 0, 0);
    case "day":
      return setHours(t, 0, 0, 0, 0);
    case "week": {
      const weekStartsOn = options?.weekStartsOn ?? 0;
      const day = weekDay(t);
      const diff = (day - weekStartsOn + 7) % 7;
      return setHours(setDate(t, date(t) - diff), 0, 0, 0, 0);
    }
    case "month":
      return setHours(setDate(t, 1), 0, 0, 0, 0);
    case "year":
      return setHours(setMonth(t, 0, 1), 0, 0, 0, 0);
  }
  return t;
};
export const startOf = dual(isDateTimeArgs, (self, part, options) =>
  mutating(self, (t) => startOfDate(t, part, options)),
);
const endOfDate = (t, part, options) => {
  switch (part) {
    case "second":
      return setMilliseconds(t, 999);
    case "minute":
      return setSeconds(t, 59, 999);
    case "hour":
      return setMinutes(t, 59, 59, 999);
    case "day":
      return setHours(t, 23, 59, 59, 999);
    case "week": {
      const weekStartsOn = options?.weekStartsOn ?? 0;
      const day = weekDay(t);
      const diff = (day - weekStartsOn + 7) % 7;
      return setHours(setDate(t, date(t) - diff + 6), 23, 59, 59, 999);
    }
    case "month":
      return setHours(setMonth(t, month(t) + 1, 0), 23, 59, 59, 999);
    case "year":
      return setHours(setMonth(t, 11, 31), 23, 59, 59, 999);
  }
  return t;
};
export const endOf = dual(isDateTimeArgs, (self, part, options) =>
  mutating(self, (t) => endOfDate(t, part, options)),
);
export const nearest = dual(isDateTimeArgs, (self, part, options) =>
  mutating(self, (millis) => {
    if (part === "millisecond") return millis;
    const startMillis = startOfDate(millis, part, options);
    const endMillis = endOfDate(millis, part, options) + 1;
    const diffStart = millis - startMillis;
    const diffEnd = endMillis - millis;
    return diffStart < diffEnd ? Internal.clip(startMillis) : Internal.clip(endMillis);
  }),
);
export const formatIso = (self) => iso(Internal.clip(self.epochMilliseconds));
export const formatIsoDate = (self) => iso(dateOf(self)).split("T")[0];
export const formatIsoDateUtc = (self) => iso(Internal.clip(self.epochMilliseconds)).split("T")[0];
export const formatIsoOffset = (self) => {
  const written = iso(dateOf(self));
  return self._tag === "Utc" ? written : `${written.slice(0, -1)}${zonedOffsetIso(self)}`;
};
export const formatIsoZoned = (self) => {
  if (self._tag === "Utc") {
    throw new TypeError("Cannot read properties of undefined (reading '_tag')");
  }
  return formatIsoOffset(self);
};

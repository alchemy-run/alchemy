import * as Equ from "./Equivalence.ts";
// effect/String
import { dual } from "./Function.ts";
import * as Option from "./Option.ts";
import * as order from "./Order.ts";
import * as predicate from "./Predicate.ts";
import * as Reducer from "./Reducer.ts";

const normalize = (n) => (n > 0 ? Math.floor(n) : 0);
// The first letter of a text: both halves of it, where it is written in two.
const first = (self) => {
  const point = self.codePointAt(0);
  return point === undefined ? "" : self.slice(0, point > 65535 ? 2 : 1);
};

export const String = Internal.string;
export const isString = predicate.isString;
export const Order = order.String;
export const Equivalence = Equ.String;
export const empty = "";
export const concat = dual(2, (self, that) => self + that);
export const toUpperCase = (self) => self.toUpperCase();
export const toLowerCase = (self) => self.toLowerCase();
export const capitalize = (self) => {
  const head = first(self);
  return toUpperCase(head) + self.slice(head.length);
};
export const uncapitalize = (self) => {
  const head = first(self);
  return toLowerCase(head) + self.slice(head.length);
};
export const replace = dual(3, (self, searchValue, replaceValue) =>
  self.replace(searchValue, replaceValue),
);
export const trim = (self) => self.trim();
export const trimStart = (self) => self.trimStart();
export const trimEnd = (self) => self.trimEnd();
export const slice = (a, b, c) =>
  typeof a === "string" ? a.slice(b, c) : (self) => self.slice(a, b);
export const isEmpty = (self) => self.length === 0;
export const isNonEmpty = (self) => self.length > 0;
// A text the engine holds is whole: half a letter is never one.
const text = (self) => {
  if (typeof self !== "string") {
    throw new Error("what is asked of a text, asked of something that is none");
  }
  return self;
};
export const isWellFormed = (self) => text(self).length >= 0;
export const toWellFormed = (self) => text(self);
export const hasNonWhitespace = (self) => self.trim().length > 0;
export const length = (self) => self.length;
export const split = dual(2, (self, separator) => {
  const out = self.split(separator);
  return out.length > 0 ? out : [self];
});
export const includes = (a, b, c) =>
  typeof b === "string" ? a.includes(b, c) : (self) => self.includes(a, b);
export const startsWith = (a, b, c) =>
  typeof b === "string" ? a.startsWith(b, c) : (self) => self.startsWith(a, b);
export const endsWith = (a, b, c) =>
  typeof b === "string" ? a.endsWith(b, c) : (self) => self.endsWith(a, b);
export const charCodeAt = dual(2, (self, index) =>
  Option.filter(Option.some(self.charCodeAt(index)), (charCode) => charCode === charCode),
);
export const substring = (a, b, c) =>
  typeof a === "string" ? a.substring(b, c) : (self) => self.substring(a, b);
export const at = dual(2, (self, index) => Option.fromUndefinedOr(self.at(index)));
export const charAt = dual(2, (self, index) =>
  Option.filter(Option.some(self.charAt(index)), isNonEmpty),
);
export const codePointAt = dual(2, (self, index) =>
  Option.fromUndefinedOr(self.codePointAt(index)),
);
const toIndex = (i) => (i >= 0 ? Option.some(i) : Option.none());
export const indexOf = (a, b, c) =>
  typeof b === "string" ? toIndex(a.indexOf(b, c)) : (self) => toIndex(self.indexOf(a, b));
export const lastIndexOf = (a, b, c) =>
  typeof b === "string" ? toIndex(a.lastIndexOf(b, c)) : (self) => toIndex(self.lastIndexOf(a, b));
export const padEnd = (a, b, c) =>
  typeof a === "string" ? a.padEnd(b, c) : (self) => self.padEnd(a, b);
export const padStart = (a, b, c) =>
  typeof a === "string" ? a.padStart(b, c) : (self) => self.padStart(a, b);
export const repeat = dual(2, (self, count) => self.repeat(normalize(count)));
export const replaceAll = dual(3, (self, searchValue, replaceValue) =>
  self.replaceAll(searchValue, replaceValue),
);
export const takeLeft = dual(2, (self, n) => self.slice(0, normalize(n)));
export const takeRight = dual(2, (self, n) =>
  self.slice(self.length - Math.min(normalize(n), self.length), Infinity),
);
// The lines of a text, each with what ends it or without: the library gives them one at a
// time, and here they are a list, which a loop or a spread reads the same.
const linesSeparated = (self, stripped) => {
  const out = [];
  let index = 0;
  const length = self.length;
  while (index < length) {
    const start = index;
    while (index < length && self.charCodeAt(index) !== 13 && self.charCodeAt(index) !== 10) {
      index = index + 1;
    }
    let end = index;
    if (index < length) {
      const code = self.charCodeAt(index);
      index = index + 1;
      if (index < length && code === 13 && self.charCodeAt(index) === 10) {
        index = index + 1;
      }
      if (!stripped) {
        end = index;
      }
    }
    out.push(self.substring(start, end));
  }
  return out;
};
export const linesIterator = (self) => linesSeparated(self, true);
export const linesWithSeparators = (s) => linesSeparated(s, false);
export const stripMarginWith = dual(2, (self, marginChar) => {
  let out = "";
  for (const line of linesWithSeparators(self)) {
    let index = 0;
    while (index < line.length && line.charAt(index) <= " ") {
      index = index + 1;
    }
    const stripped =
      index < line.length && line.charAt(index) === marginChar ? line.substring(index + 1) : line;
    out = out + stripped;
  }
  return out;
});
export const stripMargin = (self) => stripMarginWith(self, "|");
const underscores = (self) => self.replaceAll("_", "").length === 0;
export const snakeToCamel = (self) => {
  if (self.length === 0 || (self.length % 2 === 0 && self.charAt(0) === "_" && underscores(self)))
    return "";
  let str = self.charAt(0);
  let i = 1;
  while (i < self.length) {
    if (self.charAt(i) === "_") {
      i++;
      str += self.charAt(i).toUpperCase();
    } else {
      str += self.charAt(i);
    }
    i++;
  }
  return str;
};
export const snakeToPascal = (self) => {
  if (self.length === 0 || (self.length % 2 === 0 && self.charAt(0) === "_" && underscores(self)))
    return "";
  let str = self.charAt(0).toUpperCase();
  let i = 1;
  while (i < self.length) {
    if (self.charAt(i) === "_") {
      i++;
      str += self.charAt(i).toUpperCase();
    } else {
      str += self.charAt(i);
    }
    i++;
  }
  return str;
};
export const snakeToKebab = (self) => self.replaceAll("_", "-");
// Before each capital of the twenty-six, an underscore.
const underscored = (self) => {
  let out = "";
  for (let i = 0; i < self.length; i++) {
    const code = self.charCodeAt(i);
    out += code >= 65 && code <= 90 ? "_" + self.charAt(i) : self.charAt(i);
  }
  return out;
};
export const camelToSnake = (self) => underscored(self).toLowerCase();
export const pascalToSnake = (self) =>
  (self.slice(0, 1) + underscored(self.slice(1))).toLowerCase();
export const kebabToSnake = (self) => self.replaceAll("-", "_");
// A text in another case. The library splits it where a small letter meets a capital, a
// letter a digit, and so on, by what every letter of every script is: here a text is split
// by the letters and digits of ASCII, and one that holds any other letter is not followed.
const upper = (code) => code >= 65 && code <= 90;
const lower = (code) => code >= 97 && code <= 122;
const digit = (code) => code >= 48 && code <= 57;
const letter = (code) => upper(code) || lower(code);
const plain = (input) => {
  for (let i = 0; i < input.length; i++) {
    if (input.charCodeAt(i) > 127) {
      return Internal.unread("the case of a text that holds a letter outside ASCII");
    }
  }
  return true;
};
// Every place two letters meet as `first` and `second` say, with a mark put between: the
// next is looked for after both, as a pattern put in place everywhere is.
const between = (input, first, second, width) => {
  let out = "";
  let i = 0;
  while (i < input.length) {
    if (i + width < input.length + 1 && first(input, i) && second(input, i + 1)) {
      out += input.charAt(i) + "\u0000" + input.slice(i + 1, i + width);
      i += width;
    } else {
      out += input.charAt(i);
      i++;
    }
  }
  return out;
};
const where = (is) => (input, i) => i < input.length && is(input.charCodeAt(i));
const lowerUpper = (input) =>
  between(
    input,
    where((code) => lower(code) || digit(code)),
    where(upper),
    2,
  );
const upperUpper = (input) =>
  between(input, where(upper), (text, i) => where(upper)(text, i) && where(lower)(text, i + 1), 3);
const letterDigit = (input) => between(input, where(letter), where(digit), 2);
const digitLetter = (input) => between(input, where(digit), where(letter), 2);
const normalizeCase = (input, splits, delimiter, transform) => {
  plain(input);
  let result = input;
  for (const split of splits) {
    result = split(result);
  }
  // Each run of what is no letter and no digit is one mark.
  let stripped = "";
  let marked = false;
  for (let i = 0; i < result.length; i++) {
    const code = result.charCodeAt(i);
    if (letter(code) || digit(code)) {
      stripped += result.charAt(i);
      marked = false;
    } else if (!marked) {
      stripped += "\u0000";
      marked = true;
    }
  }
  let start = 0;
  let end = stripped.length;
  while (stripped.charAt(start) === "\u0000") {
    start++;
  }
  while (stripped.charAt(end - 1) === "\u0000") {
    end--;
  }
  if (start >= end) return "";
  return stripped
    .slice(start, end)
    .split("\u0000")
    .map((part, index) => transform(part, index))
    .join(delimiter);
};
const every = [lowerUpper, upperUpper, letterDigit, digitLetter];
export const noCase = dual(
  (args) => typeof args[0] === "string",
  (input, options) => {
    if (options?.splitRegExp !== undefined || options?.stripRegExp !== undefined) {
      return Internal.unread("String.noCase with a pattern of its own to split or strip by");
    }
    return normalizeCase(
      input,
      every,
      options?.delimiter ?? " ",
      options?.transform ?? toLowerCase,
    );
  },
);
const pascalCaseTransform = (input) =>
  input.charAt(0).toUpperCase() + input.substring(1).toLowerCase();
export const pascalCase = noCase({ delimiter: "", transform: pascalCaseTransform });
const camelCaseTransform = (input, index) =>
  index === 0 ? input.toLowerCase() : pascalCaseTransform(input);
export const camelCase = noCase({ delimiter: "", transform: camelCaseTransform });
export const constantCase = noCase({ delimiter: "_", transform: toUpperCase });
export const configCase = (self) => normalizeCase(self, [lowerUpper, upperUpper], "_", toUpperCase);
export const kebabCase = noCase({ delimiter: "-" });
export const snakeCase = noCase({ delimiter: "_" });
export const ReducerConcat = Reducer.make((a, b) => a + b, "");

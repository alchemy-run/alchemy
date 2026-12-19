/**
 * A check a schema holds a value to, as the engine is told of it. `assumes` is
 * what is known of a value the check let through, and `holds` what is enough
 * for a value to pass it, each a truth of `v` as the solver writes it: a text
 * is a `String`, a number a `Real`. Either is left out where the solver has no
 * way to say it. Every check is named, and the engine asks the schema itself
 * by that name of a value it knows whole: see {@link answer}.
 */
export interface Predicate {
  readonly name: string;
  readonly assumes?: string;
  readonly holds?: string;
}

/** A check as the schema keeps it: one filter, or a group of them. */
export interface Check {
  readonly annotations?: {
    readonly representation?: {
      readonly id?: string;
      readonly payload?: Readonly<Record<string, unknown>> | null;
    };
    readonly arbitraryConstraint?: {
      readonly patterns?: ReadonlyArray<{ readonly source: string; readonly flags: string }>;
    };
  };
  readonly checks?: ReadonlyArray<Check>;
  readonly run?: (input: unknown, ast: unknown, options: object) => unknown;
}

const unnamed = new WeakMap<object, string>();
let named = 0;

/** Each check by its name, and the node it is held on: what {@link answer} runs. */
const known = new Map<string, { readonly check: Check; readonly ast: unknown }>();

/**
 * A check's name: what its schema says of it where it says, so two checks
 * share a name only where they let the same values through, and otherwise the
 * check itself, so a filter of the model's own is the same one wherever its
 * schema is used.
 */
const nameOf = (check: Check): string => {
  const { id, payload } = check.annotations?.representation ?? {};
  if (id !== undefined) return JSON.stringify([id, payload ?? null]);
  let name = unnamed.get(check);
  if (name === undefined) {
    name = `check ${named++}`;
    unnamed.set(check, name);
  }
  return name;
};

/** The filters a node holds its values to: a group is each of its own. */
export const filtersOf = (checks: ReadonlyArray<Check> | undefined): ReadonlyArray<Check> =>
  (checks ?? []).flatMap((check) =>
    check.checks !== undefined ? filtersOf(check.checks) : [check],
  );

/** The check as the engine is told of it, kept so the engine can ask of it. */
export const predicate = (
  check: Check,
  ast: unknown,
  kind: "text" | "number" | "other",
): Predicate => {
  const name = nameOf(check);
  known.set(name, { check, ast });
  const said = kind === "text" ? textual(check) : kind === "number" ? numeric(check) : undefined;
  return {
    name,
    ...(said?.assumes === undefined ? {} : { assumes: said.assumes }),
    ...(said?.holds === undefined ? {} : { holds: said.holds }),
  };
};

/** What the schema's own check says of a value: `undefined` where it could not run. */
export const answer = (name: string, value: unknown): boolean | undefined => {
  const held = known.get(name);
  if (held?.check.run === undefined) return undefined;
  try {
    return held.check.run(revived(value), held.ast, {}) === undefined;
  } catch {
    return undefined;
  }
};

/** A value as the engine writes it: `undefined` and numbers JSON has no way to write are named. */
const revived = (value: unknown): unknown => {
  if (Array.isArray(value)) return value.map(revived);
  if (value !== null && typeof value === "object") {
    const record = value as Readonly<Record<string, unknown>>;
    if (record.$undefined === true) return undefined;
    if (typeof record.$number === "string") return Number(record.$number);
    return Object.fromEntries(Object.entries(record).map(([key, held]) => [key, revived(held)]));
  }
  return value;
};

interface Said {
  readonly assumes?: string;
  readonly holds?: string;
}

const exactly = (truth: string): Said => ({ assumes: truth, holds: truth });

/** A text the solver reads: every character written by its code point. */
const literal = (text: string): string => {
  let written = "";
  for (let at = 0; at < text.length;) {
    const code = text.codePointAt(at)!;
    written += `\\u{${code.toString(16)}}`;
    at += code > 0xffff ? 2 : 1;
  }
  return `"${written}"`;
};

/** A lone half of a character: JavaScript reads a text by these, the solver never does. */
const halved = (text: string) =>
  /[\uD800-\uDFFF]/.test(text.replace(/[\uD800-\uDBFF][\uDC00-\uDFFF]/g, ""));

const range = (from: number, to: number) =>
  `(re.range "\\u{${from.toString(16)}}" "\\u{${to.toString(16)}}")`;

/** What JavaScript's `trim` takes off either end. */
const BLANK = [
  [0x09, 0x0d],
  [0x20, 0x20],
  [0xa0, 0xa0],
  [0x1680, 0x1680],
  [0x2000, 0x200a],
  [0x2028, 0x2029],
  [0x202f, 0x202f],
  [0x205f, 0x205f],
  [0x3000, 0x3000],
  [0xfeff, 0xfeff],
] as const;
const blank = `(re.union ${BLANK.map(([from, to]) => range(from, to)).join(" ")})`;

/** Texts of ASCII characters but those from `from` to `to`, which no case maps a text out of. */
const asciiBut = (from: number, to: number) =>
  `(re.union ${range(0, from - 1)} ${range(to + 1, 0x7f)})`;

const textual = (check: Check): Said | undefined => {
  const { id, payload } = check.annotations?.representation ?? {};
  const held = (payload ?? {}) as Readonly<Record<string, unknown>>;
  const count = (key: string) =>
    typeof held[key] === "number" ? (held[key] as number) : undefined;
  // JavaScript counts a text's length in halves of a character where it has to: one
  // character is one or two of them, so the solver's count is held on the side it can say.
  const halves = (least: number | undefined, most: number | undefined): Said => {
    const assumes: Array<string> = [];
    const holds: Array<string> = [];
    if (least !== undefined) {
      assumes.push(`(>= (* 2 (str.len v)) ${least})`);
      holds.push(`(>= (str.len v) ${least})`);
    }
    if (most !== undefined) {
      assumes.push(`(<= (str.len v) ${most})`);
      holds.push(`(<= (* 2 (str.len v)) ${most})`);
    }
    return { assumes: `(and true ${assumes.join(" ")})`, holds: `(and true ${holds.join(" ")})` };
  };
  const points = (least: number | undefined, most: number | undefined): Said =>
    exactly(
      `(and true ${least === undefined ? "" : `(>= (str.len v) ${least})`} ${
        most === undefined ? "" : `(<= (str.len v) ${most})`
      })`,
    );
  switch (id) {
    case "effect/schema/isMinLength":
      return halves(count("minLength"), undefined);
    case "effect/schema/isMaxLength":
      return halves(undefined, count("maxLength"));
    case "effect/schema/isBetweenLength":
      return halves(count("minimum"), count("maximum"));
    case "effect/schema/isMinCodePoints":
      return points(count("minCodePoints"), undefined);
    case "effect/schema/isMaxCodePoints":
      return points(undefined, count("maxCodePoints"));
    case "effect/schema/isBetweenCodePoints":
      return points(count("minimum"), count("maximum"));
    case "effect/schema/isStartingWith":
      return typeof held.startsWith === "string" && !halved(held.startsWith)
        ? exactly(`(str.prefixof ${literal(held.startsWith)} v)`)
        : undefined;
    case "effect/schema/isEndingWith":
      return typeof held.endsWith === "string" && !halved(held.endsWith)
        ? exactly(`(str.suffixof ${literal(held.endsWith)} v)`)
        : undefined;
    case "effect/schema/isIncluding":
      return typeof held.includes === "string" && !halved(held.includes)
        ? exactly(`(str.contains v ${literal(held.includes)})`)
        : undefined;
    case "effect/schema/isTrimmed":
      return exactly(
        `(not (str.in_re v (re.union (re.++ ${blank} re.all) (re.++ re.all ${blank}))))`,
      );
    // A case is changed by more than ASCII: what is known is that no ASCII letter of the
    // other case is left, and what is enough is a text of ASCII without them.
    case "effect/schema/isLowercased":
      return {
        assumes: `(not (str.in_re v (re.++ re.all ${range(0x41, 0x5a)} re.all)))`,
        holds: `(str.in_re v (re.* ${asciiBut(0x41, 0x5a)}))`,
      };
    case "effect/schema/isUppercased":
      return {
        assumes: `(not (str.in_re v (re.++ re.all ${range(0x61, 0x7a)} re.all)))`,
        holds: `(str.in_re v (re.* ${asciiBut(0x61, 0x7a)}))`,
      };
    case "effect/schema/isCapitalized":
      return {
        assumes: `(not (str.in_re v (re.++ ${range(0x61, 0x7a)} re.all)))`,
        holds: `(or (= v "") (str.in_re v (re.++ ${asciiBut(0x61, 0x7a)} re.all)))`,
      };
    case "effect/schema/isUncapitalized":
      return {
        assumes: `(not (str.in_re v (re.++ ${range(0x41, 0x5a)} re.all)))`,
        holds: `(or (= v "") (str.in_re v (re.++ ${asciiBut(0x41, 0x5a)} re.all)))`,
      };
    // Each of these is a pattern's `test`, and keeps the pattern it tests.
    case "effect/schema/isPattern":
    case "effect/schema/isUUID":
    case "effect/schema/isGUID":
    case "effect/schema/isULID":
    case "effect/schema/isAscii":
    case "effect/schema/isStringFinite":
    case "effect/schema/isStringBigInt":
    case "effect/schema/isStringSymbol": {
      const patterns = check.annotations?.arbitraryConstraint?.patterns;
      const pattern =
        id === "effect/schema/isPattern" && typeof held.source === "string"
          ? { source: held.source, flags: typeof held.flags === "string" ? held.flags : "" }
          : patterns?.length === 1
            ? patterns[0]
            : undefined;
      const tested = pattern === undefined ? undefined : regex(pattern.source, pattern.flags);
      return tested === undefined ? undefined : exactly(`(str.in_re v ${tested})`);
    }
    default:
      return undefined;
  }
};

const numeric = (check: Check): Said | undefined => {
  const { id, payload } = check.annotations?.representation ?? {};
  if (id !== "effect/schema/isMultipleOf") return undefined;
  const divisor = (payload ?? {}).divisor;
  // A multiple of a number as written: what `Number.remainder` reads it as, to its digits.
  if (typeof divisor !== "number" || !Number.isFinite(divisor) || divisor === 0) return undefined;
  return exactly(`(is_int (/ v ${real(divisor)}))`);
};

const real = (value: number): string => {
  const written = Math.abs(value).toString();
  if (/e/i.test(written)) {
    const [digits, exponent] = written.split(/e/i) as [string, string];
    const power = `(^ 10.0 ${exponent.startsWith("-") ? `(- ${exponent.slice(1)})` : exponent.replace("+", "")})`;
    const scaled = `(* ${digits.includes(".") ? digits : `${digits}.0`} ${power})`;
    return value < 0 ? `(- ${scaled})` : scaled;
  }
  const decimal = written.includes(".") ? written : `${written}.0`;
  return value < 0 ? `(- ${decimal})` : decimal;
};

// ---------------------------------------------------------------------------------------
// A JavaScript pattern as the solver reads one: what `RegExp.test` says of a text.
// ---------------------------------------------------------------------------------------

/** The last character the solver has. */
const LAST = 0x2ffff;

type Ranges = ReadonlyArray<readonly [number, number]>;

const normal = (ranges: Ranges): Ranges => {
  const sorted = [...ranges].sort((a, b) => a[0] - b[0]);
  const out: Array<[number, number]> = [];
  for (const [from, to] of sorted) {
    const last = out.at(-1);
    if (last !== undefined && from <= last[1] + 1) last[1] = Math.max(last[1], to);
    else out.push([from, to]);
  }
  return out;
};

const complement = (ranges: Ranges): Ranges => {
  const out: Array<[number, number]> = [];
  let next = 0;
  for (const [from, to] of normal(ranges)) {
    if (from > next) out.push([next, from - 1]);
    next = to + 1;
  }
  if (next <= LAST) out.push([next, LAST]);
  return out;
};

const DIGIT: Ranges = [[0x30, 0x39]];
const WORD: Ranges = [
  [0x30, 0x39],
  [0x41, 0x5a],
  [0x5f, 0x5f],
  [0x61, 0x7a],
];
const SPACE: Ranges = BLANK;
const LINE: Ranges = [
  [0x0a, 0x0a],
  [0x0d, 0x0d],
  [0x2028, 0x2029],
];

/** Thrown where a pattern is not read: the solver reads it otherwise than JavaScript does. */
const UNREAD: unique symbol = Symbol("unread");

interface Node {
  readonly re: string;
}

/**
 * `RegExp.test` of a pattern, as the solver writes it: nothing where the
 * pattern says something it has no way to, or reads otherwise than JavaScript.
 * Without the `u` flag JavaScript reads a text by halves of a character, so a
 * set of characters is read only where it holds no character the two read
 * apart: nothing past the first plane, and no half.
 */
export const regex = (source: string, flags: string): string | undefined => {
  if (/[^guyd]/.test(flags.replace("i", ""))) return undefined;
  const unicode = flags.includes("u");
  const folded = flags.includes("i");
  // A pattern read with its case folded in full is not one the solver can read.
  if (folded && unicode) return undefined;
  const sticky = flags.includes("y");
  let at = 0;
  const peek = () => source[at];
  const eat = (char: string) => {
    if (source[at] !== char) throw UNREAD;
    at++;
  };

  const set = (ranges: Ranges): string => {
    let all = normal(ranges);
    if (folded) {
      if (all.some(([, to]) => to > 0x7f)) throw UNREAD;
      const more: Array<[number, number]> = [];
      for (const [from, to] of all)
        for (let code = from; code <= to; code++) {
          if (code >= 0x41 && code <= 0x5a) more.push([code + 32, code + 32]);
          if (code >= 0x61 && code <= 0x7a) more.push([code - 32, code - 32]);
        }
      all = normal([...all, ...more]);
    }
    if (!unicode && all.some(([from, to]) => to > 0xffff || (from <= 0xdfff && to >= 0xd800)))
      throw UNREAD;
    if (all.length === 0) return "re.none";
    const parts = all.map(([from, to]) => range(from, to));
    return parts.length === 1 ? parts[0]! : `(re.union ${parts.join(" ")})`;
  };

  const hex = (digits: number): number => {
    const text = source.slice(at, at + digits);
    if (!/^[0-9a-fA-F]+$/.test(text) || text.length !== digits) throw UNREAD;
    at += digits;
    return parseInt(text, 16);
  };

  /** An escape after `\`: its characters, or what it stands for. */
  const escape = (inClass: boolean): Ranges => {
    const char = source[at++];
    switch (char) {
      case undefined:
        throw UNREAD;
      case "d":
        return DIGIT;
      case "D":
        return complement(DIGIT);
      case "w":
        return WORD;
      case "W":
        return complement(WORD);
      case "s":
        return SPACE;
      case "S":
        return complement(SPACE);
      case "n":
        return [[0x0a, 0x0a]];
      case "r":
        return [[0x0d, 0x0d]];
      case "t":
        return [[0x09, 0x09]];
      case "v":
        return [[0x0b, 0x0b]];
      case "f":
        return [[0x0c, 0x0c]];
      case "0":
        if (/[0-9]/.test(peek() ?? "")) throw UNREAD;
        return [[0, 0]];
      case "x": {
        const code = hex(2);
        return [[code, code]];
      }
      case "u": {
        if (peek() === "{") {
          if (!unicode) throw UNREAD;
          at++;
          const end = source.indexOf("}", at);
          if (end < 0) throw UNREAD;
          const code = parseInt(source.slice(at, end), 16);
          at = end + 1;
          if (!Number.isFinite(code)) throw UNREAD;
          return [[code, code]];
        }
        const code = hex(4);
        return [[code, code]];
      }
      case "b":
        if (inClass) return [[0x08, 0x08]];
        throw UNREAD;
      default:
        // A back reference, a word boundary, a property, a control: not read.
        if (/[1-9BkpPc]/.test(char)) throw UNREAD;
        if (unicode && /[A-Za-z0-9]/.test(char)) throw UNREAD;
        return [[char.codePointAt(0)!, char.codePointAt(0)!]];
    }
  };

  /** One character, read as JavaScript reads it: by halves where it is not `u`. */
  const one = (): number => {
    const code = unicode ? source.codePointAt(at)! : source.charCodeAt(at);
    at += code > 0xffff ? 2 : 1;
    return code;
  };

  const klass = (): string => {
    eat("[");
    const negated = peek() === "^";
    if (negated) at++;
    const ranges: Array<readonly [number, number]> = [];
    const item = (): Ranges => {
      if (peek() === "\\") {
        at++;
        return escape(true);
      }
      const code = one();
      return [[code, code]];
    };
    while (peek() !== "]") {
      if (peek() === undefined) throw UNREAD;
      const from = item();
      if (peek() === "-" && source[at + 1] !== "]" && source[at + 1] !== undefined) {
        at++;
        const to = item();
        if (
          from.length !== 1 ||
          to.length !== 1 ||
          from[0]![0] !== from[0]![1] ||
          to[0]![0] !== to[0]![1]
        )
          throw UNREAD;
        ranges.push([from[0]![0], to[0]![0]]);
      } else ranges.push(...from);
    }
    eat("]");
    return set(negated ? complement(ranges) : ranges);
  };

  const atom = (): string => {
    const char = peek();
    switch (char) {
      case "(": {
        at++;
        if (peek() === "?") {
          at++;
          if (peek() === ":") at++;
          else if (peek() === "<" && /[A-Za-z_$]/.test(source[at + 1] ?? "")) {
            const end = source.indexOf(">", at);
            if (end < 0) throw UNREAD;
            at = end + 1;
          } else throw UNREAD;
        }
        const inner = alternation(false);
        eat(")");
        return inner.re;
      }
      case "[":
        return klass();
      case ".":
        at++;
        return set(complement(LINE));
      case "\\":
        at++;
        return set(escape(false));
      case "^":
      case "$":
        // An anchor anywhere but at the ends of the whole: not read.
        throw UNREAD;
      case ")":
      case "|":
      case "*":
      case "+":
      case "?":
      case "{":
      case undefined:
        throw UNREAD;
      default: {
        const code = one();
        return set([[code, code]]);
      }
    }
  };

  const quantified = (): string => {
    const inner = atom();
    const char = peek();
    let re = inner;
    if (char === "*") {
      at++;
      re = `(re.* ${inner})`;
    } else if (char === "+") {
      at++;
      re = `(re.+ ${inner})`;
    } else if (char === "?") {
      at++;
      re = `(re.opt ${inner})`;
    } else if (char === "{") {
      const match = /^\{(\d+)(,(\d*))?\}/.exec(source.slice(at));
      if (match === null) throw UNREAD;
      at += match[0].length;
      const least = Number(match[1]);
      if (match[2] === undefined) re = `((_ re.loop ${least} ${least}) ${inner})`;
      else if (match[3] === "")
        re = `(re.++ ((_ re.loop ${least} ${least}) ${inner}) (re.* ${inner}))`;
      else re = `((_ re.loop ${least} ${Number(match[3])}) ${inner})`;
    } else return re;
    // A lazy quantifier matches what a greedy one does: `test` asks only whether one does.
    if (peek() === "?") at++;
    if (/[*+?{]/.test(peek() ?? "")) throw UNREAD;
    return re;
  };

  const sequence = (): string => {
    const parts: Array<string> = [];
    while (peek() !== undefined && peek() !== "|" && peek() !== ")") {
      if (
        peek() === "$" &&
        (source[at + 1] === undefined || source[at + 1] === "|" || source[at + 1] === ")")
      )
        break;
      parts.push(quantified());
    }
    return parts.length === 0
      ? `(str.to_re "")`
      : parts.length === 1
        ? parts[0]!
        : `(re.++ ${parts.join(" ")})`;
  };

  /** Branches, each anchored at its own ends where it is the whole pattern's. */
  const alternation = (whole: boolean): Node => {
    const branches: Array<string> = [];
    for (;;) {
      const start = whole && peek() === "^";
      if (start) at++;
      const body = sequence();
      const end = whole && peek() === "$";
      if (end) at++;
      else if (!whole && peek() === "$") throw UNREAD;
      branches.push(
        whole ? `(re.++ ${start || sticky ? "" : "re.all "}${body}${end ? "" : " re.all"})` : body,
      );
      if (peek() !== "|") break;
      at++;
    }
    return { re: branches.length === 1 ? branches[0]! : `(re.union ${branches.join(" ")})` };
  };

  try {
    const read = alternation(true);
    if (at !== source.length) return undefined;
    return read.re;
  } catch (error) {
    if (error === UNREAD) return undefined;
    throw error;
  }
};

// A model's file written a little otherwise, many times over: a comparison turned round, an
// `and` made an `or`, a number moved by one, `every` made `some`. Nobody wrote the rules of
// such a model to be true or to be false, and nobody tuned a proof to it: what the engine
// says of each can only be held against what another way of finding out says.

/** What is put in place of what. Spaces are part of each, as the formatter writes them. */
const SWAPS: ReadonlyArray<readonly [string, string]> = [
  [" === ", " !== "],
  [" !== ", " === "],
  [" < ", " <= "],
  [" <= ", " < "],
  [" > ", " >= "],
  [" >= ", " > "],
  [" < ", " > "],
  [" > ", " < "],
  [" && ", " || "],
  [" || ", " && "],
  [" + ", " - "],
  [" - ", " + "],
  [".every(", ".some("],
  [".some(", ".every("],
  ["true", "false"],
  ["false", "true"],
  // What a schema lets through: a whole number made any number, a bound made to take its end.
  ["Schema.Int", "Schema.Number"],
  ["Schema.Number", "Schema.Int"],
  ["Schema.isGreaterThan(", "Schema.isGreaterThanOrEqualTo("],
  ["Schema.isGreaterThanOrEqualTo(", "Schema.isGreaterThan("],
  ["Schema.isLessThan(", "Schema.isLessThanOrEqualTo("],
  ["Schema.isLessThanOrEqualTo(", "Schema.isLessThan("],
];

/** The same numbers every run: a generator seeded with one number. */
const seeded = (seed: number) => () => {
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};

interface Site {
  readonly line: number;
  readonly column: number;
  readonly old: string;
  readonly made: string;
}

/** Whether a place in a line is inside a text written there. */
const quoted = (line: string, column: number) => {
  let inside: string | undefined;
  for (let at = 0; at < column; at++) {
    const letter = line[at]!;
    if (inside === undefined) {
      if (letter === '"' || letter === "'") inside = letter;
    } else if (letter === inside && line[at - 1] !== "\\") inside = undefined;
  }
  return inside !== undefined;
};

/** Every place in a file one change fits. */
const sites = (lines: ReadonlyArray<string>): Array<Site> => {
  const found: Array<Site> = [];
  let comment = false;
  lines.forEach((line, at) => {
    const trimmed = line.trim();
    // What is only said is not what is run, and what a file imports is not its model.
    if (trimmed.startsWith("/*")) comment = true;
    const said = comment || trimmed.startsWith("//") || trimmed.startsWith("*");
    if (trimmed.includes("*/")) comment = false;
    if (said || trimmed.startsWith("import ") || trimmed === "") return;
    const code = line.split(" // ")[0]!;
    for (const [old, made] of SWAPS) {
      const word = /^[\w.]+$/.test(old);
      for (let column = code.indexOf(old); column !== -1; column = code.indexOf(old, column + 1)) {
        if (quoted(code, column)) continue;
        if (
          word &&
          (/[\w.]/.test(code[column - 1] ?? " ") || /\w/.test(code[column + old.length] ?? " "))
        )
          continue;
        found.push({ line: at, column, old, made });
      }
    }
    // A whole number written by itself: one more, and one fewer.
    for (const match of code.matchAll(/(?<![\w.$"'`-])\d+(?![\w.])/g)) {
      if (quoted(code, match.index)) continue;
      const value = Number(match[0]);
      found.push({ line: at, column: match.index, old: match[0], made: String(value + 1) });
      if (value > 0)
        found.push({ line: at, column: match.index, old: match[0], made: String(value - 1) });
    }
  });
  return found;
};

export interface Variant {
  /** What was changed, and where: `line 41: < made <=`. */
  readonly what: string;
  readonly source: string;
}

/**
 * As many of a file's variants as asked for, each with up to two changes, the same ones for
 * the same seed. A file too plain to change that many ways gives fewer.
 */
export const variants = (source: string, count: number, seed: number): Array<Variant> => {
  const lines = source.split("\n");
  const all = sites(lines);
  if (all.length === 0) return [];
  const next = seeded(seed);
  const made: Array<Variant> = [];
  const seen = new Set<string>();
  for (let tries = 0; made.length < count && tries < count * 8; tries++) {
    const picked = [all[Math.floor(next() * all.length)]!];
    // One in three is changed in two places: a rule and what it is said of, at once.
    if (next() < 0.34) {
      const other = all[Math.floor(next() * all.length)]!;
      if (other.line !== picked[0]!.line) picked.push(other);
    }
    const changed = [...lines];
    for (const site of picked)
      changed[site.line] =
        changed[site.line]!.slice(0, site.column) +
        site.made +
        changed[site.line]!.slice(site.column + site.old.length);
    const what = picked
      .map((site) => `line ${site.line + 1}: ${site.old.trim()} made ${site.made.trim()}`)
      .sort()
      .join(", ");
    if (seen.has(what)) continue;
    seen.add(what);
    made.push({ what, source: changed.join("\n") });
  }
  return made;
};

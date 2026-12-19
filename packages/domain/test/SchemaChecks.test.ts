import { spawnSync } from "node:child_process";
import { expect, it } from "@effect/vitest";
import * as S from "effect/Schema";

// The checks module is the package's own, and not exported: read from its source.
const internal = new URL("../src/internal/SchemaChecks.ts", import.meta.url).href;
const { predicate, regex } = (await import(
  internal
)) as typeof import("../src/internal/SchemaChecks.ts");

// What the engine is told of a check is what the check says: each pattern the solver reads
// is asked of every text here, and answers as `RegExp.test` does; what a check says is
// known of a value it let through holds of every one it lets through; and what is enough
// for one to pass lets nothing through the check refuses.

const texts = [
  "",
  "a",
  "abc",
  "ABC",
  "aBc",
  "Abc",
  "abc def",
  " abc",
  "abc ",
  "\tabc\n",
  "a\nb",
  "123",
  "-42",
  "4.5e-3",
  "0x1F",
  "a-b_c",
  "S-12",
  "deadbeef",
  "DEADBEEF",
  "é",
  "École",
  "ß",
  "😀",
  "a😀b",
  "550e8400-e29b-41d4-a716-446655440000",
  "01ARZ3NDEKTSV4RRFFQ69G5FAV",
  "Symbol(x)",
  " x",
  "x　",
];

const patterns: ReadonlyArray<readonly [string, string]> = [
  ["^[a-z]+$", ""],
  ["[a-z]", ""],
  ["^S-\\d+$", ""],
  ["^[0-9a-f]{8}$", ""],
  ["^[0-9a-f]{8}$", "i"],
  ["^(?:ab|c)*$", ""],
  ["^a{1,2}b?$", ""],
  ["\\s", ""],
  ["^\\w+$", ""],
  ["^.$", "u"],
  ["^.+$", "u"],
  ["^[^a-z]*$", "u"],
  ["\\d{2,}", ""],
  ["^-?\\d+$", ""],
  ["b$", ""],
  ["^a|c$", ""],
  ["^[\\u0041-\\u005A]+$", ""],
  ["(?<word>[a-z]+)-[a-z]", ""],
  ["^abc", "y"],
  ["^[a-c]{0}$", ""],
];

const literal = (text: string) =>
  `"${[...text].map((char) => `\\u{${char.codePointAt(0)!.toString(16)}}`).join("")}"`;

/** What the solver says of each script: `unsat` where what is asserted cannot be. */
const solve = (scripts: ReadonlyArray<string>): ReadonlyArray<string> => {
  const said = spawnSync("z3", ["-in"], {
    input: scripts.map((script) => `(push)\n${script}\n(check-sat)\n(pop)\n`).join(""),
    encoding: "utf8",
  });
  return said.stdout.trim().split("\n");
};

it("a pattern the solver reads answers every text as `RegExp.test` does", () => {
  const scripts: Array<string> = [];
  const asked: Array<string> = [];
  for (const [source, flags] of patterns) {
    const read = regex(source, flags);
    expect(read, `/${source}/${flags}`).toBeDefined();
    for (const text of texts) {
      if (!flags.includes("u") && /[\uD800-\uDFFF]/.test(text)) continue;
      const tested = new RegExp(source, flags).test(text);
      scripts.push(`(assert (not (= (str.in_re ${literal(text)} ${read}) ${tested})))`);
      asked.push(`/${source}/${flags} on ${JSON.stringify(text)}`);
    }
  }
  const said = solve(scripts);
  expect(asked.filter((_, at) => said[at] !== "unsat")).toEqual([]);
});

it("a pattern the solver reads otherwise than JavaScript is not read", () => {
  for (const [source, flags] of [
    ["(?=a)a", ""],
    ["(a)\\1", ""],
    ["\\bword", ""],
    ["^.$", ""],
    ["[^a]", ""],
    ["^a$", "m"],
    ["a", "iu"],
    ["\\p{L}", "u"],
    ["a(^b)", ""],
  ] as const)
    expect(regex(source, flags), `/${source}/${flags}`).toBeUndefined();
});

it("what a check of a text says holds as the check does, on each side", () => {
  const checks = [
    S.isMinLength(2),
    S.isMaxLength(2),
    S.isBetweenLength(1, 3),
    S.isMinCodePoints(2),
    S.isMaxCodePoints(2),
    S.isTrimmed(),
    S.isLowercased(),
    S.isUppercased(),
    S.isCapitalized(),
    S.isUncapitalized(),
    S.isStartingWith("a"),
    S.isEndingWith("c"),
    S.isIncluding("b"),
    S.isPattern(/^[a-z]+$/),
    S.isUUID(),
    S.isULID(),
    S.isAscii(),
  ];
  const scripts: Array<string> = [];
  const asked: Array<string> = [];
  for (const check of checks) {
    const said = predicate(check as never, S.String.ast, "text");
    const name = JSON.stringify(check.annotations?.representation ?? said.name);
    // Every check of a text here is one the solver says something of.
    expect(said.assumes ?? said.holds, name).toBeDefined();
    for (const text of texts) {
      const passes = check.run(text, S.String.ast, {}) === undefined;
      const v = `(let ((v ${literal(text)})) `;
      // What is known of a value the check let through is true of it.
      if (passes && said.assumes !== undefined) {
        scripts.push(`(assert (not ${v}${said.assumes})))`);
        asked.push(`${name} assumes, of ${JSON.stringify(text)}`);
      }
      // What is enough for a value to pass lets nothing through the check refuses.
      if (!passes && said.holds !== undefined) {
        scripts.push(`(assert ${v}${said.holds}))`);
        asked.push(`${name} holds, of ${JSON.stringify(text)}`);
      }
    }
  }
  const said = solve(scripts);
  expect(asked.filter((_, at) => said[at] !== "unsat")).toEqual([]);
});

it("what `isMultipleOf` says holds as the check does", () => {
  const check = S.isMultipleOf(0.5);
  const said = predicate(check as never, S.Number.ast, "number");
  const scripts: Array<string> = [];
  const asked: Array<string> = [];
  for (const value of [0, 0.5, 1, 1.25, -3, -2.5, 7.1]) {
    const passes = check.run(value, S.Number.ast, {}) === undefined;
    const digits = `${Math.abs(value)}`.includes(".")
      ? `${Math.abs(value)}`
      : `${Math.abs(value)}.0`;
    const written = value < 0 ? `(- ${digits})` : digits;
    scripts.push(`(assert (not (= (let ((v ${written})) ${said.holds}) ${passes})))`);
    asked.push(String(value));
  }
  const results = solve(scripts);
  expect(asked.filter((_, at) => results[at] !== "unsat")).toEqual([]);
});

import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import { fileURLToPath } from "node:url";
import * as Native from "@alchemy.run/domain/Native";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { afterAll, beforeAll, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import { cases, helpers, state } from "./support/cases.ts";

// What the engine runs is one table (`formal-effect --support`). These tests hold every row
// of it to what the real code does: a row that is run has a rule that stands and its
// opposite that is broken, in JavaScript and in the engine alike; a row that is refused has
// a rule the engine says it did not run. Nothing is passed by default.

interface Row {
  readonly kind: string;
  readonly name: string;
  readonly runs: boolean;
}

const table: ReadonlyArray<Row> = JSON.parse(
  execFileSync(Native.binary() ?? "formal-effect", ["--support"], { encoding: "utf8" }),
);
const idOf = (row: Row) => `${row.kind}:${row.name}`;

const dir = new URL("./.generated/", import.meta.url);

/** A model with one rule for each expression, and one for its opposite. */
const modelOf = (name: string, rules: ReadonlyArray<string>, opposite: boolean) => `// @ts-nocheck
import * as Domain from "@alchemy.run/domain";
import * as Array from "effect/Array";
import * as Option from "effect/Option";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
${helpers}
export class Lit extends Domain.Event("Lit", {}) {}
export class Light extends Domain.Command("Light", {
  input: { truthId: Schema.String },
  events: [Lit],
}) {}
const lit = () => (${state});
const Held = Schema.Struct({ on: Schema.Boolean, held: Schema.Any });
export class Truth extends Domain.Aggregate("Truth", {
  id: Schema.String,
  state: Held,
  initial: { on: false, held: lit() },
  commands: [Light],
  keyOf: (cmd) => cmd.truthId,
  decide: { Light: () => [new Lit({})] },
  evolve: { Lit: (truth) => ({ ...truth, on: true }) },
  invariants: {
${rules.map((rule, at) => `    r${at}: ({ on, held: s }) => !on || (${rule}),`).join("\n")}
  },
}) {}
${
  opposite
    ? `export class Dimmed extends Domain.Event("Dimmed", {}) {}
export class Dim extends Domain.Command("Dim", {
  input: { lieId: Schema.String },
  events: [Dimmed],
}) {}
export class Lie extends Domain.Aggregate("Lie", {
  id: Schema.String,
  state: Held,
  initial: { on: false, held: lit() },
  commands: [Dim],
  keyOf: (cmd) => cmd.lieId,
  decide: { Dim: () => [new Dimmed({})] },
  evolve: { Dimmed: (lie) => ({ ...lie, on: true }) },
  invariants: {
${rules.map((rule, at) => `    r${at}: ({ on, held: s }) => !on || !(${rule}),`).join("\n")}
  },
}) {}`
    : ""
}
export class ${name} extends Domain.Model("${name}", { aggregates: [Truth${opposite ? ", Lie" : ""}] }) {}
export class ${name}Api extends Domain.Api("${name}Api", {
  model: ${name},
  commands: ["Light"${opposite ? ', "Dim"' : ""}],
  views: [],
  streams: [],
  queries: [],
}) {}
`;

interface Made {
  readonly model: never;
  readonly api: never;
  readonly source: URL;
  /** What JavaScript makes of each rule of the lit model, by the rule's place. */
  readonly truths: ReadonlyArray<boolean | string>;
  readonly lies: ReadonlyArray<boolean | string>;
}

/** Write a model of these rules, and ask the real code of each. */
const make = async (
  name: string,
  rules: ReadonlyArray<string>,
  opposite: boolean,
): Promise<Made> => {
  const source = new URL(`${name}.model.ts`, dir);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(source, modelOf(name, rules, opposite));
  const module = (await import(fileURLToPath(source))) as Record<string, unknown>;
  const asked = (aggregate: unknown) => {
    const { initial, invariants } = (
      aggregate as {
        readonly definition: {
          readonly initial: { readonly held: unknown };
          readonly invariants: Record<string, (state: unknown) => boolean>;
        };
      }
    ).definition;
    return rules.map((_, at) => {
      try {
        return invariants[`r${at}`]!({ on: true, held: initial.held });
      } catch (error) {
        return `threw ${String(error)}`;
      }
    });
  };
  return {
    model: module[name] as never,
    api: module[`${name}Api`] as never,
    source,
    truths: asked(module.Truth),
    lies: opposite ? asked(module.Lie) : [],
  };
};

beforeAll(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});
afterAll(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

/** Every form of code the parser can give a handler or a rule. */
const forms = [
  // Expressions.
  "ArrayExpression",
  "ArrowFunctionExpression",
  "AssignmentExpression",
  "AwaitExpression",
  "BinaryExpression",
  "CallExpression",
  "ChainExpression",
  "ClassExpression",
  "ConditionalExpression",
  "FunctionExpression",
  "Identifier",
  "ImportExpression",
  "Literal",
  "LogicalExpression",
  "MemberExpression",
  "MetaProperty",
  "NewExpression",
  "ObjectExpression",
  "ParenthesizedExpression",
  "SequenceExpression",
  "SpreadElement",
  "Super",
  "TaggedTemplateExpression",
  "TemplateLiteral",
  "ThisExpression",
  "UnaryExpression",
  "UpdateExpression",
  "YieldExpression",
  "TSAsExpression",
  "TSSatisfiesExpression",
  "TSNonNullExpression",
  "TSTypeAssertion",
  "TSInstantiationExpression",
  // Statements.
  "BlockStatement",
  "BreakStatement",
  "ClassDeclaration",
  "ContinueStatement",
  "DebuggerStatement",
  "DoWhileStatement",
  "EmptyStatement",
  "ExpressionStatement",
  "ForInStatement",
  "ForOfStatement",
  "ForStatement",
  "FunctionDeclaration",
  "IfStatement",
  "LabeledStatement",
  "ReturnStatement",
  "SwitchStatement",
  "ThrowStatement",
  "TryStatement",
  "VariableDeclaration",
  "WhileStatement",
  // Patterns.
  "ArrayPattern",
  "AssignmentPattern",
  "ObjectPattern",
  "RestElement",
];

/** Rows whose cases need an effect run, a policy or a saga: held to the real model elsewhere. */
const elsewhere = (row: Row) =>
  (row.kind === "library" &&
    /^(Effect|DurableClock|DurableDeferred|Workflow|Activity|Stream|Optic|DateTime|Domain|Layer|Schema|Exit)\./.test(
      row.name,
    )) ||
  idOf(row) === "syntax:YieldExpression";

it("every form of code has a row, and every row has a case of what it says", () => {
  const syntax = table.filter((row) => row.kind === "syntax").map((row) => row.name);
  expect([...syntax].sort()).toEqual([...forms].sort());
  expect(new Set(table.map(idOf)).size).toBe(table.length);
  const known = new Set(table.map(idOf));
  // A case names only rows there are.
  expect(cases.flatMap((one) => one.rows).filter((row) => !known.has(row))).toEqual([]);
  // A row that is run has a case that is run, and a row that is refused a case that is refused.
  const covered = (row: Row) =>
    cases.some((one) => one.rows.includes(idOf(row)) && (one.refused === true) === !row.runs);
  expect(
    table.filter((row) => !elsewhere(row) && !covered(row)).map(idOf),
    "rows with no case",
  ).toEqual([]);
  // A case of a refused row is refused: it cannot be held to both.
  expect(
    cases
      .filter(
        (one) =>
          one.refused !== true &&
          one.rows.some((row) => table.find((held) => idOf(held) === row)?.runs === false),
      )
      .map((one) => one.js),
  ).toEqual([]);
});

it.effect(
  "every row is what JavaScript makes of it: what it runs it agrees on, and what it refuses it says",
  () =>
    Effect.gen(function* () {
      const made = yield* Effect.promise(() =>
        make(
          "Rows",
          cases.map((one) => one.js),
          true,
        ),
      );
      // The real code: every case is true, and its opposite false.
      expect(
        cases
          .filter((_, at) => made.truths[at] !== true)
          .map((one, at) => [one.js, made.truths[at]]),
        "not true in JavaScript",
      ).toEqual([]);
      expect(cases.filter((_, at) => made.lies[at] !== false).map((one) => one.js)).toEqual([]);

      for (const proofs of [false, true]) {
        const report = yield* Native.check(made.model, {
          source: made.source,
          apis: [made.api],
          proofs,
        });
        const found = Object.fromEntries(report.rules.map((rule) => [rule.name, rule.standing]));
        const wrong = cases.flatMap((one, at) => {
          const truth = found[`Truth.r${at}`];
          const lie = found[`Lie.r${at}`];
          const right =
            one.refused === true
              ? truth === "skipped" && lie === "skipped"
              : (truth === "checked" || truth === "proved") && lie === "broken";
          return right ? [] : [`${one.js}  →  the rule ${truth}, its opposite ${lie}`];
        });
        expect(wrong, `proofs: ${proofs}`).toEqual([]);
        // Each one it refused is named, with what stopped it.
        const refused = cases.flatMap((one, at) => (one.refused === true ? [at] : []));
        for (const at of refused) {
          expect(
            (report.unread ?? []).filter((note) =>
              note.startsWith(`Truth.r${at} is a rule the engine does not run: `),
            ),
            cases[at]!.js,
          ).toHaveLength(1);
        }
        expect(report.unread).toHaveLength(refused.length * 2);
      }
    }).pipe(Effect.provide(NodeServices.layer)),
  300_000,
);

/** One value of each kind an operator can be given, as it is written. */
const kinds: Record<string, string> = {
  undefined: "undefined",
  null: "null",
  true: "true",
  false: "false",
  zero: "0",
  negativeZero: "(0 * -1)",
  one: "1",
  negative: "(-1)",
  fraction: "1.5",
  nan: "(0 / 0)",
  infinity: "(1 / 0)",
  negativeInfinity: "(-1 / 0)",
  empty: '""',
  letter: '"a"',
  digit: '"1"',
  later: '"b"',
  emptyList: "[]",
  list: "[1]",
  emptyObject: "({})",
  object: "({ a: 1 })",
};
const made = (kind: string) => ["emptyList", "list", "emptyObject", "object"].includes(kind);
const text = (kind: string) => ["empty", "letter", "digit", "later"].includes(kind);

/** A value JavaScript came to, as it is written: what the engine has to come to as well. */
const written = (value: unknown): string | undefined =>
  value === undefined
    ? "undefined"
    : value === null
      ? "null"
      : typeof value === "boolean"
        ? String(value)
        : typeof value === "string"
          ? JSON.stringify(value)
          : typeof value !== "number"
            ? undefined
            : Number.isNaN(value)
              ? "(0 / 0)"
              : value === Number.POSITIVE_INFINITY
                ? "(1 / 0)"
                : value === Number.NEGATIVE_INFINITY
                  ? "(-1 / 0)"
                  : Object.is(value, -0)
                    ? "(0 * -1)"
                    : value < 0
                      ? `(${value})`
                      : String(value);

interface Asked {
  readonly rule: string;
  /** Whether the engine may say it did not run it: an operand it does not follow. */
  readonly mayRefuse: boolean;
  readonly what: string;
}

/** Every operator on every pairing of kinds, with what JavaScript makes of each. */
const matrix = (): ReadonlyArray<Asked> => {
  const run = (expression: string): unknown => new Function(`return (${expression});`)();
  const out: Array<Asked> = [];
  const ask = (expression: string, mayRefuse: boolean) => {
    const literal = written(run(expression));
    // What comes to something made is not compared: whether two are the same is not followed.
    if (literal === undefined) return;
    out.push({ rule: `same(${expression}, ${literal})`, mayRefuse, what: expression });
  };
  const names = Object.keys(kinds);
  for (const left of names) {
    for (const right of names) {
      const [a, b] = [kinds[left]!, kinds[right]!];
      const anyMade = made(left) || made(right);
      // The same, and not: of two things made it is whether they are one, which is not followed.
      for (const op of ["===", "!=="])
        ask(
          `${a} ${op} ${b}`,
          made(left) &&
            made(right) &&
            (left.includes("List") || left === "list") ===
              (right.includes("List") || right === "list"),
        );
      // Before and after: a text against anything but a text is turned into a number first.
      for (const op of ["<", "<=", ">", ">="])
        ask(`${a} ${op} ${b}`, anyMade || text(left) !== text(right));
      // `+` joins where either side is text, and adds where neither is.
      ask(`${a} + ${b}`, text(left) || text(right) ? false : anyMade);
      for (const op of ["-", "*", "/", "%"])
        ask(`${a} ${op} ${b}`, anyMade || text(left) || text(right));
      for (const op of ["&&", "||", "??"]) ask(`(${a} ${op} ${b})`, false);
    }
    const a = kinds[left]!;
    ask(`!${a}`, false);
    ask(`-${a}`, made(left) || text(left));
    ask(`+${a}`, made(left) || text(left));
    ask(`void ${a}`, false);
    ask(`(${a} ? 1 : 2)`, false);
    ask(`${a} == null`, false);
    ask(`${a} != null`, false);
    ask(`\`<\${${a}}>\``, false);
  }
  return out;
};

it.effect(
  "every operator, on every pairing of kinds of value, comes to what JavaScript makes of it",
  () =>
    Effect.gen(function* () {
      const asked = matrix();
      expect(asked.length).toBeGreaterThan(5_000);
      const made = yield* Effect.promise(() =>
        make(
          "Matrix",
          asked.map((one) => one.rule),
          false,
        ),
      );
      // The real code agrees with what was written of it, or the test is wrong.
      expect(asked.filter((_, at) => made.truths[at] !== true).map((one) => one.rule)).toEqual([]);

      const report = yield* Native.check(made.model, {
        source: made.source,
        apis: [made.api],
        proofs: false,
      });
      const found = Object.fromEntries(report.rules.map((rule) => [rule.name, rule.standing]));
      // Never another answer: it agrees, or it says it did not run it.
      expect(
        asked
          .filter((_, at) => !["checked", "skipped"].includes(found[`Truth.r${at}`]!))
          .map((one) => one.what),
        "another answer than JavaScript's",
      ).toEqual([]);
      // And it runs all it says it runs: it refuses only an operand it does not follow.
      expect(
        asked
          .filter((one, at) => (found[`Truth.r${at}`] === "skipped") !== one.mayRefuse)
          .map((one) => `${one.what} ${one.mayRefuse ? "was run" : "was refused"}`),
        "refused, or run, where the table says otherwise",
      ).toEqual([]);
    }).pipe(Effect.provide(NodeServices.layer)),
  300_000,
);

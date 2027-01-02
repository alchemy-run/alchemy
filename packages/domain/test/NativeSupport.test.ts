import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import { fileURLToPath } from "node:url";
import * as Native from "@alchemy.run/domain/Native";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { afterAll, beforeAll, expect, it } from "@effect/vitest";
import * as BigDecimal from "effect/BigDecimal";
import * as Cause from "effect/Cause";
import * as Chunk from "effect/Chunk";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Graph from "effect/Graph";
import * as HashMap from "effect/HashMap";
import * as HashSet from "effect/HashSet";
import * as Option from "effect/Option";
import * as Rational from "effect/Rational";
import * as Result from "effect/Result";
import { cases, helpers, state } from "./support/cases.ts";
import { effectCases, effectHelpers } from "./support/effects.ts";
import { endless, library, libraryHelpers, modules, pool, unfuzzed } from "./support/library.ts";
import { states } from "./support/real.ts";

// What the engine runs is one table (`symbolic --support`). These tests hold every row
// of it to what the real code does: a row that is run has a rule that stands and its
// opposite that is broken, in JavaScript and in the engine alike; a row that is refused has
// a rule the engine says it did not run. Nothing is passed by default.

interface Row {
  readonly kind: string;
  readonly name: string;
  readonly runs: boolean;
}

const table: ReadonlyArray<Row> = JSON.parse(
  execFileSync(Native.binary(process.env.SYMBOLIC_BINARY) ?? "symbolic", ["--support"], {
    encoding: "utf8",
  }),
);
const idOf = (row: Row) => `${row.kind}:${row.name}`;

const dir = new URL("./.generated/", import.meta.url);

/** What a generated model imports where it is not told otherwise. */
const imports = `import * as Array from "effect/Array";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Optic from "effect/Optic";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as SchemaIssue from "effect/SchemaIssue";`;

/** Every module of the library the engine runs any of, each under its own name. */
const libraryImports = `${modules.map((module) => `import * as ${module} from "effect/${module}";`).join("\n")}
import * as Schema from "effect/Schema";
import * as Arr from "effect/Array";
import { pipe, flow, identity } from "effect/Function";`;

/** A model with one rule for each expression, and one for its opposite. */
const modelOf = (
  name: string,
  rules: ReadonlyArray<string>,
  opposite: boolean,
  header = `${imports}\n${helpers}`,
) => `// @ts-nocheck
import * as Domain from "@alchemy.run/domain";
${header}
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
  header?: string,
): Promise<Made> => {
  const source = new URL(`${name}.model.ts`, dir);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(source, modelOf(name, rules, opposite, header));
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

/**
 * Rows whose cases need a saga, a clock, a request context or a whole model: the fixture
 * models run them, and `NativeCorpus.test.ts` holds those to real runs.
 */
const elsewhere = (row: Row) =>
  row.kind === "library" &&
  (/^(DurableClock|DurableDeferred|Workflow|Activity|Optic|DateTime|Domain|Layer|Schema|Exit)\./.test(
    row.name,
  ) ||
    ["Effect.sleep", "Effect.provideService"].includes(row.name));

it("every form of code has a row, and every row has a case of what it says", () => {
  const syntax = table.filter((row) => row.kind === "syntax").map((row) => row.name);
  expect([...syntax].sort()).toEqual([...forms].sort());
  expect(new Set(table.map(idOf)).size).toBe(table.length);
  const known = new Set(table.map(idOf));
  // What the cases of the library call, by name: `Array.take`.
  const named = new Set(
    library.flatMap((one) => one.match(/\b[A-Z][A-Za-z]*\.[A-Za-z_$][\w$]*/g) ?? []),
  );
  // A case names only rows there are.
  expect(cases.flatMap((one) => one.rows).filter((row) => !known.has(row))).toEqual([]);
  // A row that is run has a case that is run, and a row that is refused a case that is refused.
  const covered = (row: Row) =>
    cases.some((one) => one.rows.includes(idOf(row)) && (one.refused === true) === !row.runs) ||
    (row.runs && effectCases.some((one) => one.rows.includes(idOf(row)))) ||
    (row.runs && row.kind === "library" && named.has(row.name));
  expect(effectCases.flatMap((one) => one.rows).filter((row) => !known.has(row))).toEqual([]);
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

/**
 * A value JavaScript came to, as a model writes it: what the engine has to come to as well.
 * Nothing for a value a model cannot write: a function, a class of the library.
 */
/** Whether a value is only something to loop over: what the library gives lazily. */
const lazy = (value: unknown): value is Iterable<unknown> =>
  typeof value === "object" &&
  value !== null &&
  !Array.isArray(value) &&
  Symbol.iterator in value &&
  !Option.isOption(value) &&
  !Result.isResult(value) &&
  !Exit.isExit(value) &&
  Object.getPrototypeOf(value) === Object.prototype;

/** What something to loop over gives, where it ends before long: nothing where it does not. */
const itemsOf = (value: Iterable<unknown>): ReadonlyArray<unknown> | undefined => {
  const out: Array<unknown> = [];
  try {
    for (const item of value) {
      if (out.length >= 1_000) return undefined;
      out.push(item);
    }
  } catch {
    return undefined;
  }
  return out;
};

const literal = (value: unknown): string | undefined => {
  const plain = written(value);
  if (plain !== undefined) return plain;
  if (typeof value !== "object" || value === null) return undefined;
  const all = (parts: ReadonlyArray<string | undefined>) =>
    parts.every((part) => part !== undefined) ? (parts as ReadonlyArray<string>) : undefined;
  if (Array.isArray(value)) {
    // A place nothing was put in is not `undefined` to everything that reads it.
    if (Object.keys(value).length !== value.length) return undefined;
    const items = all(value.map(literal));
    return items && `[${items.join(", ")}]`;
  }
  if (Option.isOption(value)) {
    if (Option.isNone(value)) return "Option.none()";
    const held = literal(value.value);
    return held && `Option.some(${held})`;
  }
  if (Result.isResult(value)) {
    const held = literal(Result.isSuccess(value) ? value.success : value.failure);
    return held && `Result.${Result.isSuccess(value) ? "succeed" : "fail"}(${held})`;
  }
  // A copy of what the library made, field by field, is not what it made: no model writes it.
  if (
    Object.getPrototypeOf(value) === Object.prototype &&
    (Cause.isCause(value) ||
      Exit.isExit(value) ||
      Cause.isReason(value) ||
      Duration.isDuration(value))
  ) {
    return undefined;
  }
  // A hash map and a hash set, as the library makes one that holds the same.
  if (HashMap.isHashMap(value) || HashSet.isHashSet(value)) {
    if (Object.getPrototypeOf(value) === Object.prototype) return undefined;
    let held: ReadonlyArray<unknown>;
    try {
      held = [...(value as Iterable<unknown>)];
    } catch {
      return undefined;
    }
    const items = literal(held);
    return items && `${HashMap.isHashMap(value) ? "HashMap" : "HashSet"}.fromIterable(${items})`;
  }
  // A decimal, as the library makes one of the same digits and scale.
  if (BigDecimal.isBigDecimal(value)) {
    if (Object.getPrototypeOf(value) === Object.prototype) return undefined;
    return typeof value.value === "bigint" && Number.isSafeInteger(value.scale)
      ? `BigDecimal.make(${written(value.value)}, ${written(value.scale)})`
      : undefined;
  }
  // A fraction, as the library makes one of the same two whole numbers.
  if (Rational.isRational(value)) {
    if (Object.getPrototypeOf(value) === Object.prototype) return undefined;
    return typeof value.numerator === "bigint" &&
      typeof value.denominator === "bigint" &&
      value.denominator !== 0n
      ? `Rational.makeUnsafe(${written(value.numerator)}, ${written(value.denominator)})`
      : undefined;
  }
  // A trie, as the library makes one of the same pairs.
  if (typeof value === "object" && "~effect/Trie" in value) {
    if (Object.getPrototypeOf(value) === Object.prototype) return undefined;
    let held: ReadonlyArray<unknown>;
    try {
      held = [...(value as unknown as Iterable<unknown>)];
    } catch {
      return undefined;
    }
    // One made of what is no trie holds a count that is not what it gives: no model writes it.
    if ((value as { readonly _count?: unknown })._count !== held.length) return undefined;
    const items = literal(held);
    return items && `Trie.fromIterable(${items})`;
  }
  // A graph, as the library makes one of the same nodes and edges.
  if (Graph.isGraph(value)) {
    if (Object.getPrototypeOf(value) === Object.prototype || value.mutable) return undefined;
    let held: unknown;
    try {
      held = Graph.toSnapshot(value);
    } catch {
      return undefined;
    }
    const snapshot = literal(held);
    return snapshot && `Graph.fromSnapshot(${snapshot})`;
  }
  // A chunk, as the library makes one of the same items.
  if (Chunk.isChunk(value)) {
    if (Object.getPrototypeOf(value) === Object.prototype) return undefined;
    // One made of what is no list is not one a model writes.
    let held: unknown;
    try {
      held = Chunk.toReadonlyArray(value);
    } catch {
      return undefined;
    }
    if (!Array.isArray(held) || held.length !== value.length) return undefined;
    const items = literal(held);
    return items && (held.length === 0 ? "Chunk.empty()" : `Chunk.fromIterable(${items})`);
  }
  // An error the library fails with, and what ends a run of values.
  if (Cause.isDone(value)) {
    // A copy of one, with some of its fields gone or changed, is not one a model writes.
    const copied = value as { readonly _tag?: unknown };
    if (Object.keys(value).length !== 3 || !("value" in value) || copied._tag !== "Done") {
      return undefined;
    }
    const held = literal((value as { readonly value: unknown }).value);
    return held && `Cause.Done(${held})`;
  }
  for (const [name, is] of [
    ["NoSuchElementError", Cause.isNoSuchElementError],
    ["TimeoutError", Cause.isTimeoutError],
    ["IllegalArgumentError", Cause.isIllegalArgumentError],
    ["ExceededCapacityError", Cause.isExceededCapacityError],
  ] as const) {
    if (is(value)) {
      if (!(value instanceof Error)) return undefined;
      const message = literal(value.message);
      return message && `new Cause.${name}(${message})`;
    }
  }
  if (Cause.isUnknownError(value)) return undefined;
  // A moment, as the library makes one at the same time, in UTC or a fixed time from it.
  if (DateTime.isDateTime(value)) {
    if (Object.getPrototypeOf(value) === Object.prototype) return undefined;
    // One at no time is the same as nothing but itself: no model writes it again.
    if (typeof value.epochMilliseconds !== "number" || Number.isNaN(value.epochMilliseconds)) {
      return undefined;
    }
    const at = written(value.epochMilliseconds);
    if (value._tag === "Utc") return `DateTime.mapEpochMillis(DateTime.makeUnsafe(0), () => ${at})`;
    const zone = value.zone;
    return DateTime.isTimeZoneOffset(zone) &&
      typeof zone.offset === "number" &&
      !Number.isNaN(zone.offset)
      ? `DateTime.mapEpochMillis(DateTime.makeZonedUnsafe(0, { timeZone: DateTime.zoneMakeOffset(${written(zone.offset)}) }), () => ${at})`
      : undefined;
  }
  if (DateTime.isTimeZone(value)) {
    if (Object.getPrototypeOf(value) === Object.prototype) return undefined;
    return DateTime.isTimeZoneOffset(value) &&
      typeof value.offset === "number" &&
      !Number.isNaN(value.offset)
      ? `DateTime.zoneMakeOffset(${written(value.offset)})`
      : undefined;
  }
  // A length of time, as the library makes one that holds the same.
  if (Duration.isDuration(value)) {
    const held = value.value;
    // One made of what is no number is not one a model writes.
    if (held._tag === "Millis") {
      return typeof held.millis === "number"
        ? `Duration.millis(${written(held.millis)})`
        : undefined;
    }
    if (held._tag === "Nanos") {
      return typeof held.nanos === "bigint" ? `Duration.nanos(${written(held.nanos)})` : undefined;
    }
    return held._tag === "Infinity" ? "Duration.infinity" : "Duration.negativeInfinity";
  }
  // How an effect ended, and why it failed: each reason as the library makes it.
  if (Cause.isCause(value)) {
    // One made of something that is no list of reasons is not one a model writes.
    if (!Array.isArray(value.reasons) || !value.reasons.every(Cause.isReason)) return undefined;
    const reasons = all(
      value.reasons.map((reason) => {
        if (reason._tag === "Interrupt") return undefined;
        const held = literal(reason._tag === "Fail" ? reason.error : reason.defect);
        return held && `Cause.make${reason._tag}Reason(${held})`;
      }),
    );
    return reasons && `Cause.fromReasons([${reasons.join(", ")}])`;
  }
  if (Exit.isExit(value)) {
    const held = literal(Exit.isSuccess(value) ? value.value : value.cause);
    return held && `Exit.${Exit.isSuccess(value) ? "succeed" : "failCause"}(${held})`;
  }
  if (Cause.isReason(value)) {
    if (value._tag === "Interrupt") return undefined;
    const held = literal(value._tag === "Fail" ? value.error : value.defect);
    return held && `Cause.make${value._tag}Reason(${held})`;
  }
  const proto = Object.getPrototypeOf(value);
  if (proto !== Object.prototype && proto !== null) return undefined;
  const fields = all(
    Object.entries(value).map(([key, held]) => {
      const made = literal(held);
      return made && `${JSON.stringify(key)}: ${made}`;
    }),
  );
  return fields && `({ ${fields.join(", ")} })`;
};

it.effect(
  "every function of the library comes to what the real library makes of it",
  () =>
    Effect.gen(function* () {
      const header = `${libraryImports}\n${libraryHelpers}`;
      fs.mkdirSync(dir, { recursive: true });
      // The real library first: each expression is run, and what it came to is written down.
      const asked = new URL("Library.asked.ts", dir);
      fs.writeFileSync(
        asked,
        `// @ts-nocheck\n${header}\nconst s = (${state});\nexport const asked = [\n${library
          .map((one) => `  () => (${one}),`)
          .join("\n")}\n];\n`,
      );
      const real = (yield* Effect.promise(() => import(fileURLToPath(asked)))) as {
        readonly asked: ReadonlyArray<() => unknown>;
      };
      const rules = library.map((one, at) => {
        let value: unknown;
        try {
          value = real.asked[at]!();
        } catch (error) {
          return { one, rule: undefined, why: `threw ${String(error)}` };
        }
        // What is only to loop over is held to the list it gives.
        if (lazy(value)) {
          const given = itemsOf(value);
          const items = given && literal(given);
          return items === undefined
            ? { one, rule: undefined, why: "came to what no model writes" }
            : { one, rule: `Equal.equals([...(${one})], ${items})`, why: "" };
        }
        const made = literal(value);
        if (made === undefined)
          return { one, rule: undefined, why: "came to what no model writes" };
        return {
          one,
          rule:
            written(value) === undefined
              ? `Equal.equals(${one}, ${made})`
              : `same(${one}, ${made})`,
          why: "",
        };
      });
      expect(
        rules.filter((rule) => rule.rule === undefined).map((rule) => `${rule.one}: ${rule.why}`),
        "a case the real library gives no value a model can write",
      ).toEqual([]);
      const made = yield* Effect.promise(() =>
        make(
          "Library",
          rules.map((rule) => rule.rule!),
          true,
          header,
        ),
      );
      expect(
        rules
          .filter((_, at) => made.truths[at] !== true)
          .map((rule, at) => [rule.rule, made.truths[at]]),
        "not true in JavaScript",
      ).toEqual([]);
      for (const proofs of [false, true]) {
        const report = yield* Native.check(made.model, {
          source: made.source,
          apis: [made.api],
          proofs,
        });
        const found = Object.fromEntries(report.rules.map((rule) => [rule.name, rule.standing]));
        const unread = report.unread ?? [];
        const wrong = rules.flatMap((rule, at) => {
          const truth = found[`Truth.r${at}`];
          const lie = found[`Lie.r${at}`];
          if ((truth === "checked" || truth === "proved") && lie === "broken") return [];
          const why = unread.find((note) => note.startsWith(`Truth.r${at} `));
          return [
            `${rule.rule}  →  the rule ${truth}, its opposite ${lie}${why ? `: ${why}` : ""}`,
          ];
        });
        expect(wrong, `proofs: ${proofs}`).toEqual([]);
        expect(unread, "what it did not run").toEqual([]);
      }
    }).pipe(Effect.provide(NodeServices.layer)),
  600_000,
);

it.effect(
  "no function of the library gives another answer than the real one, whatever it is given",
  () =>
    Effect.gen(function* () {
      const header = `${libraryImports}\n${libraryHelpers}`;
      fs.mkdirSync(dir, { recursive: true });
      // Every function the table says is run, called with one, two and three of the pool:
      // each alone, and of the pairings as many as a fixed sequence draws.
      const next = seeded(7919);
      const draw = () => pool[Math.floor(next() * pool.length)]!;
      const functions = table
        .filter((row) => row.kind === "library" && row.runs)
        .map((row) => row.name)
        .filter((name) => {
          const [module, member] = name.split(".");
          return (
            modules.includes(module!) &&
            !unfuzzed.includes(module!) &&
            !endless.includes(name) &&
            member !== "*"
          );
        });
      expect(functions.length).toBeGreaterThan(400);
      const calls = functions.flatMap((name) => [
        ...pool.map((a) => `${name}(${a})`),
        ...Array.from({ length: 36 }, () => `${name}(${draw()}, ${draw()})`),
        ...Array.from({ length: 16 }, () => `${name}(${draw()}, ${draw()}, ${draw()})`),
        // Written without the value it works on, and then given it.
        ...Array.from({ length: 16 }, () => `${name}(${draw()})(${draw()})`),
        ...Array.from({ length: 8 }, () => `${name}(${draw()}, ${draw()})(${draw()})`),
      ]);
      const asked = new URL("Fuzz.asked.ts", dir);
      fs.writeFileSync(
        asked,
        `// @ts-nocheck\n${header}\nexport const asked = [\n${calls
          .map((one) => `  () => (${one}),`)
          .join("\n")}\n];\n`,
      );
      const real = (yield* Effect.promise(() => import(fileURLToPath(asked)))) as {
        readonly asked: ReadonlyArray<() => unknown>;
      };
      // What the real library gives each call. One that throws, or gives what a model
      // cannot write, says nothing the engine can be held to.
      const rules = calls.flatMap((one, at) => {
        let value: unknown;
        try {
          value = real.asked[at]!();
        } catch {
          return [];
        }
        let asked = one;
        if (lazy(value)) {
          value = itemsOf(value);
          if (value === undefined) return [];
          asked = `[...(${one})]`;
        }
        const made = literal(value);
        // A function written out as text is its source, which is not the same text twice.
        if (made === undefined || made.includes("=>")) return [];
        return [
          {
            one,
            rule:
              written(value) === undefined
                ? `Equal.equals(${asked}, ${made})`
                : `same(${asked}, ${made})`,
          },
        ];
      });
      expect(rules.length).toBeGreaterThan(5_000);
      const made = yield* Effect.promise(() =>
        make(
          "Fuzz",
          rules.map((rule) => rule.rule),
          false,
          header,
        ),
      );
      expect(
        rules.filter((_, at) => made.truths[at] !== true).map((rule) => rule.rule),
        "not true in JavaScript",
      ).toEqual([]);
      const report = yield* Native.check(made.model, {
        source: made.source,
        apis: [made.api],
        proofs: false,
      });
      const found = Object.fromEntries(report.rules.map((rule) => [rule.name, rule.standing]));
      expect(
        rules
          .filter((_, at) => !["checked", "skipped"].includes(found[`Truth.r${at}`]!))
          .map((rule) => `${found[`Truth.r${rules.indexOf(rule)}`]}: ${rule.rule}`),
        "another answer than the real library's",
      ).toEqual([]);
      // And it runs most of what the real library answers, so the calls it is held to
      // are not a few: what it refuses is a value of a kind a function was not written for.
      const ran = rules.filter((_, at) => found[`Truth.r${at}`] === "checked").length;
      process.stderr.write(
        `fuzz: ${calls.length} calls, ${rules.length} the real library answers, ${ran} of them run\n`,
      );
      expect(ran / rules.length).toBeGreaterThan(0.6);
    }).pipe(Effect.provide(NodeServices.layer)),
  900_000,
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
          : typeof value === "bigint"
            ? value < 0n
              ? `(${value}n)`
              : `${value}n`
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

/** The same numbers every run: a generator seeded with one number. */
const seeded = (seed: number) => () => {
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};

/**
 * Programs written at random out of what the table says is run: expressions of each kind
 * of value built of each other, and small functions that loop and give names other values.
 * A row is held to JavaScript by its own case; these hold what rows make together.
 */
const programs = (seed: number, count: number): ReadonlyArray<string> => {
  const next = seeded(seed);
  const pick = <T>(from: ReadonlyArray<T>): T => from[Math.floor(next() * from.length)]!;
  const number = (depth: number, names: ReadonlyArray<string>): string => {
    const leaf = () =>
      pick([
        ...["0", "1", "2", "3", "(-1)", "0.5", "10", "1.5", "7"],
        ...["s.zero", "s.one", "s.two", "s.half", "s.less"],
        ...names,
      ]);
    if (depth <= 0) return leaf();
    const sub = () => number(depth - 1, names);
    return pick([
      leaf,
      () => `(${sub()} ${pick(["+", "-", "*", "/", "%"])} ${sub()})`,
      () => `(-${sub()})`,
      () => `Math.${pick(["abs", "floor", "ceil", "round", "trunc"])}(${sub()})`,
      () => `Math.${pick(["max", "min"])}(${sub()}, ${sub()})`,
      () => `${list(depth - 1, names)}.length`,
      () => `(${truth(depth - 1, names)} ? ${sub()} : ${sub()})`,
      () => `(${list(depth - 1, names)}[${pick(["0", "1", "5", "(-1)"])}] ?? ${sub()})`,
      () => `${list(depth - 1, names)}.reduce((sum, item) => sum + item, ${sub()})`,
      () => `${text(depth - 1, names)}.length`,
      () => `(${sub()} || ${sub()})`,
      () => `(${sub()} && ${sub()})`,
    ])();
  };
  const text = (depth: number, names: ReadonlyArray<string>): string => {
    const leaf = () => pick(['""', '"a"', '"b"', '"ab"', "s.text", "s.empty"]);
    if (depth <= 0) return leaf();
    const sub = () => text(depth - 1, names);
    return pick([
      leaf,
      () => `(${sub()} + ${sub()})`,
      () => `(${sub()} + ${number(depth - 1, names)})`,
      () => `\`\${${number(depth - 1, names)}}-\${${sub()}}\``,
      () => `(${truth(depth - 1, names)} ? ${sub()} : ${sub()})`,
      () => `\`\${${list(depth - 1, names)}}\``,
    ])();
  };
  const truth = (depth: number, names: ReadonlyArray<string>): string => {
    const leaf = () => pick(["true", "false", "s.flag"]);
    if (depth <= 0) return leaf();
    const sub = () => truth(depth - 1, names);
    const some = () => number(depth - 1, names);
    return pick([
      leaf,
      () => `(${some()} ${pick(["<", "<=", ">", ">=", "===", "!=="])} ${some()})`,
      () =>
        `(${text(depth - 1, names)} ${pick(["===", "!==", "<", ">="])} ${text(depth - 1, names)})`,
      () => `!${sub()}`,
      () => `(${sub()} ${pick(["&&", "||"])} ${sub()})`,
      () => `${list(depth - 1, names)}.includes(${some()})`,
      () => `${list(depth - 1, names)}.some((item) => item > ${some()})`,
      () => `${list(depth - 1, names)}.every((item, at) => item + at < ${some()})`,
      () => `(${pick(["s.nothing", "s.list[9]", some()])} ${pick(["==", "!="])} null)`,
      () => `!!${some()}`,
    ])();
  };
  const list = (depth: number, names: ReadonlyArray<string>): string => {
    const leaf = () => pick(["s.list", "s.none", "[1, 2]", "[0.5]", "[3, 3, (-1)]"]);
    if (depth <= 0) return leaf();
    const sub = () => list(depth - 1, names);
    const some = () => number(depth - 1, names);
    return pick([
      leaf,
      () => `[${some()}, ${some()}]`,
      () => `${sub()}.map((item, at) => item ${pick(["+", "*", "-"])} ${pick(["at", some()])})`,
      () => `${sub()}.filter((item) => item ${pick(["<", ">", "!=="])} ${some()})`,
      () => `${sub()}.concat(${sub()})`,
      () => `[...${sub()}, ${some()}]`,
      () => `${sub()}.flatMap((item) => [item, ${some()}])`,
    ])();
  };
  /** A function that loops and gives its names other values, and what it comes to. */
  const routine = (): string => {
    const names = ["a", "b"];
    const lines: Array<string> = [`let a = ${number(1, [])};`, `let b = ${number(1, [])};`];
    const block = (depth: number, inLoop: boolean): Array<string> => {
      const out: Array<string> = [];
      for (let at = 0; at < 1 + Math.floor(next() * 3); at++) {
        const name = pick(names);
        out.push(
          pick([
            () => `${name} = ${number(1, names)};`,
            () => `${name} ${pick(["+=", "-=", "*="])} ${number(1, names)};`,
            () => `${name}${pick(["++", "--"])};`,
            () =>
              depth > 0
                ? `if (${truth(1, names)}) { ${block(depth - 1, inLoop).join(" ")} } else { ${block(depth - 1, inLoop).join(" ")} }`
                : `${name} = ${number(0, names)};`,
            () =>
              depth > 0
                ? `for (const item of ${list(1, names)}) { ${block(depth - 1, true).join(" ")} ${name} += item; }`
                : `${name} += 1;`,
            () =>
              depth > 0
                ? `for (let at = 0; at < ${pick(["0", "1", "3"])}; at++) { ${block(depth - 1, true).join(" ")} ${name} += at; }`
                : `${name} -= 1;`,
            () =>
              depth > 0
                ? `{ let turns = 0; while (turns < ${pick(["0", "2", "4"])}) { turns++; ${block(depth - 1, true).join(" ")} } }`
                : `${name} *= 2;`,
            () =>
              inLoop
                ? `if (${truth(1, names)}) ${pick(["continue", "break"])};`
                : `${name} = ${name} + 1;`,
          ])(),
        );
      }
      return out;
    };
    lines.push(...block(2, false));
    return `(() => { ${lines.join(" ")} return \`\${a}|\${b}\`; })()`;
  };
  return Array.from({ length: count }, (_, at) =>
    at % 4 === 3
      ? routine()
      : pick([
          () => number(3, []),
          () => text(3, []),
          () => truth(3, []),
          () => `\`\${${list(3, [])}}\``,
        ])(),
  );
};

it.effect(
  "programs written at random out of what it runs come to what JavaScript makes of them",
  () =>
    Effect.gen(function* () {
      const held = new Function(`return (${state});`)() as unknown;
      const run = (program: string): unknown => new Function("s", `return (${program});`)(held);
      const asked = programs(4199, 2_400).flatMap((program) => {
        const literal = written(run(program));
        return literal === undefined ? [] : [{ program, rule: `same(${program}, ${literal})` }];
      });
      expect(asked.length).toBe(2_400);
      const made = yield* Effect.promise(() =>
        make(
          "Programs",
          asked.map((one) => one.rule),
          false,
        ),
      );
      expect(asked.filter((_, at) => made.truths[at] !== true).map((one) => one.program)).toEqual(
        [],
      );
      const report = yield* Native.check(made.model, {
        source: made.source,
        apis: [made.api],
        proofs: false,
      });
      const found = Object.fromEntries(report.rules.map((rule) => [rule.name, rule.standing]));
      // Every one is built of what the table says is run: each is run, and agreed on.
      expect(
        asked.flatMap((one, at) =>
          found[`Truth.r${at}`] === "checked" ? [] : [`${found[`Truth.r${at}`]}: ${one.program}`],
        ),
        "another answer than JavaScript's, or one it did not run",
      ).toEqual([]);
      expect(report.unread ?? [], "what it did not run").toEqual([]);
    }).pipe(Effect.provide(NodeServices.layer)),
  300_000,
);

/** The table as the engine's README lists it: what is run, and what is refused, by kind. */
const listed = (): string => {
  const kinds: ReadonlyArray<readonly [string, string]> = [
    ["syntax", "Statements and expressions"],
    ["literal", "Literals"],
    ["binary", "Operators between two values"],
    ["logical", "Operators that give one of two values"],
    ["unary", "Operators on one value"],
    ["method", "What a list is asked"],
    ["library", "The library"],
  ];
  const code = (row: Row) => `\`${row.name}\``;
  // The library is long: each module is written once, with what is run of it after.
  const byModule = (rows: ReadonlyArray<Row>): string => {
    const modules = new Map<string, Array<string>>();
    for (const row of rows) {
      const [module, ...member] = row.name.split(".");
      modules.set(module!, [...(modules.get(module!) ?? []), member.join(".")]);
    }
    return [...modules]
      .map(
        ([module, members]) =>
          `\`${module}\` (${members.map((member) => `\`${member}\``).join(", ")})`,
      )
      .join("; ");
  };
  return kinds
    .map(([kind, title]) => {
      const rows = table.filter((row) => row.kind === kind);
      if (kind === "library")
        return `**${title}.** Run: ${byModule(rows.filter((row) => row.runs))}.`;
      const refused = rows.filter((row) => !row.runs);
      return [
        `**${title}.** Run: ${rows
          .filter((row) => row.runs)
          .map(code)
          .join(", ")}.`,
        ...(refused.length > 0 ? [`Refused, and reported: ${refused.map(code).join(", ")}.`] : []),
      ].join(" ");
    })
    .join("\n\n");
};

// The list is written in two places, each between two marks: the engine's README, and the
// page of the docs that says what can be verified. `UPDATE_SUPPORT=1` writes both again:
// otherwise each has to be what the table says.
it.each([
  ["../../../crates/symbolic/README.md", "<!-- support:begin -->", "<!-- support:end -->"],
  [
    "../../../website/src/content/docs/domain/verifiable-code.mdx",
    "{/* support:begin */}",
    "{/* support:end */}",
  ],
])("%s lists what the table says", (path, begin, end) => {
  const file = new URL(path, import.meta.url);
  const text = fs.readFileSync(file, "utf8");
  const from = text.indexOf(begin);
  const to = text.indexOf(end);
  expect(from).toBeGreaterThan(-1);
  expect(to).toBeGreaterThan(from);
  const wanted = `${text.slice(0, from + begin.length)}\n${listed()}\n${text.slice(to)}`;
  if (process.env.UPDATE_SUPPORT) fs.writeFileSync(file, wanted);
  else expect(text).toBe(wanted);
});

/** A model with a handler for each effect, which records what the effect gives. */
const effectsModel = (want: ReadonlyArray<string> | undefined) => `// @ts-nocheck
import * as Domain from "@alchemy.run/domain";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Exit from "effect/Exit";
import { pipe } from "effect/Function";
export class Nope extends Domain.Rejection("Nope", {}) {}
export class Other extends Domain.Rejection("Other", {}) {}
${effectHelpers}
const WANT = ${JSON.stringify(want ?? [])};
${effectCases
  .map(
    (one, at) => `
export class Ran${at} extends Domain.Event("Ran${at}", { out: Schema.String }) {}
export class Run${at} extends Domain.Command("Run${at}", {
  input: { id: Schema.String },
  events: [Ran${at}],
  rejects: [Nope, Other],
}) {}
export class Case${at} extends Domain.Aggregate("Case${at}", {
  id: Schema.String,
  state: Schema.Struct({ out: Schema.String }),
  initial: { out: "" },
  commands: [Run${at}],
  keyOf: (cmd) => cmd.id,
  decide: {
    Run${at}: Effect.fn(function* () {
      const out = yield* (${one.effect});
      return [new Ran${at}({ out: \`<\${out}>\` })];
    }),
  },
  evolve: { Ran${at}: (_, event) => ({ out: event.out }) },
  invariants: {
    same: (held) => held.out === "" || held.out === WANT[${at}],
    other: (held) => held.out === "" || held.out !== WANT[${at}],
  },
}) {}`,
  )
  .join("\n")}
export class Effects extends Domain.Model("Effects", {
  aggregates: [${effectCases.map((_, at) => `Case${at}`).join(", ")}],
}) {}
export class EffectsApi extends Domain.Api("EffectsApi", {
  model: Effects,
  commands: [${effectCases.map((_, at) => `"Run${at}"`).join(", ")}],
  views: [],
  streams: [],
  queries: [],
}) {}
`;

it.effect(
  "every effect a handler yields gives what the real model records of it",
  () =>
    Effect.gen(function* () {
      fs.mkdirSync(dir, { recursive: true });
      // The real model first: each handler is run, in memory, and what it recorded is kept.
      const asked = new URL("Effects.asked.model.ts", dir);
      fs.writeFileSync(asked, effectsModel(undefined));
      const real = (yield* Effect.promise(() => import(fileURLToPath(asked)))) as Record<
        string,
        unknown
      >;
      const ran = yield* Effect.promise(() =>
        states(
          real,
          real.Effects,
          effectCases.map(
            (_, at) =>
              new (real[`Run${at}`] as new (input: unknown) => { readonly _tag: string })({
                id: "a",
              }),
          ),
        ),
      );
      expect(ran.failures, "the real model did not run a case").toEqual([]);
      const want = effectCases.map(
        (_, at) => (ran.held.get(`Case${at}/a`) as { readonly out: string } | undefined)?.out,
      );
      expect(
        effectCases
          .filter((_, at) => want[at] === undefined || want[at] === "")
          .map((one) => one.effect),
      ).toEqual([]);
      // Then the engine, of the same handlers: each records the same.
      const source = new URL("Effects.model.ts", dir);
      fs.writeFileSync(source, effectsModel(want as ReadonlyArray<string>));
      const module = (yield* Effect.promise(() => import(fileURLToPath(source)))) as Record<
        string,
        unknown
      >;
      const report = yield* Native.check(module.Effects as never, {
        source,
        apis: [module.EffectsApi as never],
        proofs: false,
      });
      expect(report.unread ?? [], "what it did not run").toEqual([]);
      const found = Object.fromEntries(report.rules.map((rule) => [rule.name, rule.standing]));
      expect(
        effectCases.flatMap((one, at) =>
          found[`Case${at}.same`] === "checked" && found[`Case${at}.other`] === "broken"
            ? []
            : [
                `${one.effect}  →  the real model records ${want[at]}; the same ${found[`Case${at}.same`]}, another ${found[`Case${at}.other`]}`,
              ],
        ),
      ).toEqual([]);
    }).pipe(Effect.provide(NodeServices.layer)),
  300_000,
);

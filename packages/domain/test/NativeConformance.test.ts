import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import * as vm from "node:vm";
import * as Native from "@alchemy.run/domain/Native";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { afterAll, beforeAll, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import {
  type Corpus,
  effectUnits,
  fetched,
  filesUnder,
  holds,
  preamble,
  test262Units,
  type Unit,
} from "./support/units.ts";

// The engine reads a model's code as JavaScript runs it, and runs `effect` from a copy of
// its code. Its own tests hold it to both: these hold it to the tests the language and the
// library are themselves held to. Each thing one of those tests says is run in Node, and
// what Node says is so the engine has to say too, or say it did not run it. It never says
// otherwise.

/** The tests of the language: the ones of the forms the engine runs. */
const TEST262: Corpus = {
  name: "test262",
  repository: "tc39/test262",
  commit: "2d7b22ad527737bf5017469aacffb5fa7ba19c60",
  directories: [
    ...[
      "addition",
      "subtraction",
      "multiplication",
      "division",
      "modulus",
      "strict-equals",
      "strict-does-not-equals",
      "less-than",
      "less-than-or-equal",
      "greater-than",
      "greater-than-or-equal",
      "logical-and",
      "logical-or",
      "logical-not",
      "coalesce",
      "conditional",
      "unary-minus",
      "unary-plus",
      "void",
      "typeof",
      "grouping",
      "concatenation",
      "template-literal",
      "array",
      "object",
      "optional-chaining",
      "arrow-function",
      "function",
      "call",
      "property-accessors",
      "member-expression",
      "assignment",
      "compound-assignment",
      "logical-assignment",
      "postfix-increment",
      "postfix-decrement",
      "prefix-increment",
      "prefix-decrement",
      "equals",
      "does-not-equals",
    ].map((form) => `test/language/expressions/${form}`),
    ...[
      "if",
      "switch",
      "for",
      "for-of",
      "while",
      "do-while",
      "break",
      "continue",
      "return",
      "block",
      "const",
      "let",
      "variable",
      "expression",
      "empty",
    ].map((form) => `test/language/statements/${form}`),
    ...["abs", "floor", "ceil", "round", "trunc", "max", "min"].map(
      (name) => `test/built-ins/Math/${name}`,
    ),
    ...[
      "map",
      "filter",
      "flatMap",
      "every",
      "some",
      "find",
      "reduce",
      "includes",
      "concat",
      "slice",
      "findIndex",
      "findLast",
      "findLastIndex",
      "at",
      "indexOf",
      "join",
    ].map((name) => `test/built-ins/Array/prototype/${name}`),
    ...[
      "startsWith",
      "endsWith",
      "includes",
      "trim",
      "trimStart",
      "trimEnd",
      "toLowerCase",
      "toUpperCase",
      "split",
      "slice",
      "substring",
      "indexOf",
      "lastIndexOf",
      "charAt",
      "charCodeAt",
      "codePointAt",
      "at",
      "padStart",
      "padEnd",
      "repeat",
      "replace",
      "replaceAll",
      "concat",
    ].map((name) => `test/built-ins/String/prototype/${name}`),
    ...["match", "matchAll", "search"].map((name) => `test/built-ins/String/prototype/${name}`),
    // Regular expressions: how one matches, and what it and a text are asked of each other.
    "test/built-ins/RegExp",
    ...["keys", "values", "entries"].map((name) => `test/built-ins/Object/${name}`),
    "test/built-ins/Array/isArray",
  ],
};

/**
 * The files of a directory that are held to, where not all of it is: of `RegExp`, how a
 * pattern matches and what one is asked. The rest is of what the engine refuses whole
 * (`\\p{…}`, the `v` and `d` flags), in thousands of files written by a program.
 */
const WITHIN: Readonly<Record<string, RegExp>> = {
  "test/built-ins/RegExp":
    /^(S15\.10\.2|prototype\/exec\/|prototype\/test\/|named-groups\/|lookBehind\/|dotall\/)/,
};

/** The tests of the library, at the commit each version of it was released from. */
const EFFECT: Readonly<Record<string, string>> = {
  "4.2.0": "b16fde22dd9ade441a56c0b05006b171cf3a31a8",
  "4.2.2": "41ae3ce37fa43400c9ec758dfaaaa07ee7708e82",
};

/** The modules of `effect` whose own tests the engine is held to: the ones it runs. */
/**
 * Tests of `effect` that are of how much it holds and not of what it answers: each builds
 * something of a hundred thousand items one at a time, which the engine does by copying.
 * They are left out, by the title they are written under.
 */
const SCALE: ReadonlyArray<string> = ["Given a large Chunk"];

const MODULES = [
  "Array",
  "BigDecimal",
  "BigInt",
  "Boolean",
  "Brand",
  "Cause",
  "Chunk",
  "Combiner",
  "Context",
  "Data",
  "DateTime",
  "Duration",
  "Equal",
  "Equivalence",
  "Exit",
  "Filter",
  "Function",
  "Graph",
  "HashMap",
  "HashSet",
  "Iterable",
  "Match",
  "Number",
  "Option",
  "Order",
  "Ordering",
  "Predicate",
  "Rational",
  "Record",
  "Redacted",
  "Reducer",
  "Result",
  "String",
  "Struct",
  "Trie",
  "Tuple",
  "UndefinedOr",
];

const dir = new URL("./.conformance/", import.meta.url);
beforeAll(() => fs.rmSync(dir, { recursive: true, force: true }));
afterAll(() => {
  if (process.env.CONFORMANCE_KEEP === undefined) fs.rmSync(dir, { recursive: true, force: true });
});

/** A model with a rule for each unit: the unit gives `true`. */
const modelOf = (name: string, header: string, units: ReadonlyArray<Unit>) => `// @ts-nocheck
import * as __Domain from "@alchemy.run/domain";
import * as __Schema from "effect/Schema";
${preamble}
${header}
${units.map((unit, at) => `const u${at} = () => {\n${unit.body}\n};`).join("\n")}
export class Lit extends __Domain.Event("Lit", {}) {}
export class Light extends __Domain.Command("Light", {
  input: { truthId: __Schema.String },
  events: [Lit],
}) {}
export class Truth extends __Domain.Aggregate("Truth", {
  id: __Schema.String,
  state: __Schema.Struct({ on: __Schema.Boolean }),
  initial: { on: false },
  commands: [Light],
  keyOf: (cmd) => cmd.truthId,
  decide: { Light: () => [new Lit({})] },
  evolve: { Lit: (truth) => ({ ...truth, on: true }) },
  invariants: {
${units.map((_, at) => `    r${at}: ({ on }) => !on || u${at}() === true,`).join("\n")}
  },
}) {}
export class ${name} extends __Domain.Model("${name}", { aggregates: [Truth] }) {}
export class ${name}Api extends __Domain.Api("${name}Api", {
  model: ${name},
  commands: ["Light"],
  views: [],
  streams: [],
  queries: [],
}) {}
`;

interface Held {
  /** The units Node says are so. */
  readonly units: number;
  /** Of those, the ones the engine ran, and said the same of. */
  readonly run: number;
  /** The ones the engine said otherwise of. */
  readonly wrong: ReadonlyArray<string>;
}

/**
 * Whether a unit of a script is so, as V8 runs it: in a world of its own, since a test of
 * the language may change what the language gives everyone, and for no longer than a second.
 */
const soInV8 = (unit: Unit): boolean => {
  try {
    return (
      vm.runInNewContext(
        `(function () {
          "use strict";
          const __same = (a, b) => (a === b ? a !== 0 || 1 / a === 1 / b : a !== a && b !== b);
          const __list = (a, b) => a.length === b.length && a.every((item, at) => __same(item, b[at]));
          return (function () {\n${unit.body}\n})();
        })()`,
        {},
        { timeout: 1_000 },
      ) === true
    );
  } catch {
    return false;
  }
};

/**
 * Hold the engine to some units: each one Node says is so, it says is so or does not run.
 *
 * A unit of a script is asked of Node as the script it is, and the engine reads it from a
 * file nothing imports: a model is imported through a reader of modules, which does not
 * take everything a script may write.
 */
const heldTo = (name: string, header: string, all: ReadonlyArray<Unit>, script = false) =>
  Effect.gen(function* () {
    const units = all.filter((unit) => holds(unit, script));
    if (units.length === 0) return { units: 0, run: 0, wrong: [] } satisfies Held;
    fs.mkdirSync(dir, { recursive: true });
    const imported = new URL(`${name}.model.ts`, dir);
    const source = script ? new URL(`${name}.read.ts`, dir) : imported;
    fs.writeFileSync(source, modelOf(name, header, units));
    if (script)
      fs.writeFileSync(
        imported,
        modelOf(
          name,
          header,
          units.map((unit) => ({ name: unit.name, body: "return true;" })),
        ),
      );
    const module = (yield* Effect.promise(() => import(fileURLToPath(imported)))) as Record<
      string,
      unknown
    >;
    const rules = (
      module.Truth as {
        readonly definition: { readonly invariants: Record<string, (state: unknown) => boolean> };
      }
    ).definition.invariants;
    const so = units.map((unit, at) => {
      try {
        return script ? soInV8(unit) : rules[`r${at}`]!({ on: true }) === true;
      } catch {
        return false;
      }
    });
    const report = yield* Native.check(module[name] as never, {
      source,
      apis: [module[`${name}Api`] as never],
      proofs: false,
    });
    const found = Object.fromEntries(report.rules.map((rule) => [rule.name, rule.standing]));
    if (process.env.CONFORMANCE_NOTES !== undefined)
      fs.appendFileSync(process.env.CONFORMANCE_NOTES, `${(report.unread ?? []).join("\n")}\n`);
    const wrong: Array<string> = [];
    let run = 0;
    units.forEach((unit, at) => {
      if (!so[at]) return;
      const standing = found[`Truth.r${at}`];
      if (standing === "checked") run++;
      else if (standing !== "skipped") {
        wrong.push(`${unit.name}: the engine says ${standing}`);
        if (process.env.CONFORMANCE_WRONG !== undefined)
          fs.appendFileSync(process.env.CONFORMANCE_WRONG, `=== ${unit.name}\n${unit.body}\n`);
      }
    });
    return { units: so.filter(Boolean).length, run, wrong } satisfies Held;
  });

/** What was held, written down: so that what the engine runs of each cannot fall unseen. */
const written = (file: string, tally: Readonly<Record<string, { units: number; run: number }>>) => {
  const kept = new URL(`./fixtures/${file}`, import.meta.url);
  if (process.env.UPDATE_STANDINGS === "1")
    fs.writeFileSync(kept, `${JSON.stringify(tally, null, 2)}\n`);
  expect(tally, "set UPDATE_STANDINGS=1 to write down what is run now").toEqual(
    JSON.parse(fs.readFileSync(kept, "utf8")),
  );
};

it.effect(
  "what test262 says of the forms the engine runs, the engine says too",
  () =>
    Effect.gen(function* () {
      const home = fetched(TEST262);
      const tally: Record<string, { units: number; run: number }> = {};
      const wrong: Array<string> = [];
      for (const directory of TEST262.directories) {
        const units = filesUnder(path.join(home, directory), ".js")
          .filter((file) => WITHIN[directory]?.test(file) ?? true)
          .flatMap((file) =>
            test262Units(
              `${directory.replace("test/", "")}/${file}`,
              fs.readFileSync(path.join(home, directory, file), "utf8"),
            ),
          );
        let held = { units: 0, run: 0 };
        // A model holds so many rules: a directory with more is several.
        for (let from = 0; from < units.length; from += 400) {
          const part = yield* heldTo(
            `T${Object.keys(tally).length}x${from}`,
            "",
            units.slice(from, from + 400),
            true,
          );
          held = { units: held.units + part.units, run: held.run + part.run };
          wrong.push(...part.wrong);
        }
        tally[directory.replace("test/", "")] = held;
      }
      const total = Object.values(tally).reduce(
        (sum, one) => ({ units: sum.units + one.units, run: sum.run + one.run }),
        { units: 0, run: 0 },
      );
      process.stderr.write(
        `test262: ${total.units} checks Node says are so, ${total.run} of them run by the engine\n`,
      );
      expect(wrong, "another answer than JavaScript's").toEqual([]);
      written("test262.json", tally);
    }).pipe(Effect.provide(NodeServices.layer)),
  1_800_000,
);

it.effect(
  "what effect's own tests say of the modules the engine runs, the engine says too",
  () =>
    Effect.gen(function* () {
      const version = (
        JSON.parse(
          fs.readFileSync(fileURLToPath(import.meta.resolve("effect/package.json")), "utf8"),
        ) as { readonly version: string }
      ).version;
      const commit = EFFECT[version];
      expect(commit, `the commit effect ${version} was released from is not written down`).not.toBe(
        undefined,
      );
      const home = fetched({
        name: "effect",
        repository: "Effect-TS/effect",
        commit: commit!,
        directories: ["packages/effect/test"],
      });
      const tally: Record<string, { units: number; run: number }> = {};
      const wrong: Array<string> = [];
      for (const module of MODULES) {
        const file = path.join(home, "packages/effect/test", `${module}.test.ts`);
        if (!fs.existsSync(file)) continue;
        const all = effectUnits(module, fs.readFileSync(file, "utf8"));
        const imports = all.imports;
        const units = all.units.filter((unit) => !SCALE.some((title) => unit.name.includes(title)));
        let held = { units: 0, run: 0 };
        const started = Date.now();
        for (let from = 0; from < units.length; from += 400) {
          const part = yield* heldTo(
            `E${module}x${from}`,
            imports.join("\n"),
            units.slice(from, from + 400),
          );
          held = { units: held.units + part.units, run: held.run + part.run };
          wrong.push(...part.wrong);
        }
        tally[module] = held;
        // A module that takes long says so: what is slow here is slow for a model too.
        if (Date.now() - started > 10_000)
          process.stderr.write(`effect/${module}: ${Math.round((Date.now() - started) / 1000)}s\n`);
      }
      const total = Object.values(tally).reduce(
        (sum, one) => ({ units: sum.units + one.units, run: sum.run + one.run }),
        { units: 0, run: 0 },
      );
      process.stderr.write(
        `effect ${version}: ${total.units} checks of its own tests Node says are so, ${total.run} of them run by the engine\n`,
      );
      expect(wrong, "another answer than the library's").toEqual([]);
      written("effect-tests.json", tally);
    }).pipe(Effect.provide(NodeServices.layer)),
  1_800_000,
);

import * as fs from "node:fs";
import { fileURLToPath } from "node:url";
import * as Native from "@alchemy.run/domain/Native";
import * as Verify from "@alchemy.run/domain/Verify";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { afterAll, beforeAll, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";

// What a name in one of a model's files stands for in another, and in a package: the engine
// reads all of them as one namespace, where JavaScript gives each file its own.

const dir = new URL("./.files/", import.meta.url);

const write = (files: Readonly<Record<string, string>>) => {
  for (const [name, text] of Object.entries(files)) {
    const file = new URL(name, dir);
    fs.mkdirSync(new URL(".", file), { recursive: true });
    fs.writeFileSync(file, text);
  }
};

/** A counter that adds while `canAdd` says so, with the rules a test asks of it. */
const counter = (imports: string, canAdd: string, invariants: string) => `// @ts-nocheck
import * as Domain from "@alchemy.run/domain";
import * as Schema from "effect/Schema";
${imports}
export class Added extends Domain.Event("Added", {}) {}
export class Add extends Domain.Command("Add", { input: { id: Schema.String }, events: [Added] }) {}
export class Counter extends Domain.Aggregate("Counter", {
  id: Schema.String,
  state: Schema.Struct({ n: Schema.Int }),
  initial: { n: 0 },
  commands: [Add],
  keyOf: (command) => command.id,
  invariants: { ${invariants} },
  decide: { Add: (counter) => (${canAdd} ? [new Added({})] : []) },
  evolve: { Added: (counter) => ({ n: counter.n + 1 }) },
}) {}
export class Counters extends Domain.Model("Counters", { aggregates: [Counter] }) {}
export class CountersApi extends Domain.Api("CountersApi", {
  model: Counters, commands: ["Add"], views: [], streams: [], queries: [],
}) {}
`;

beforeAll(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});
afterAll(() => {
  if (process.env.KEEP_GENERATED !== "1") fs.rmSync(dir, { recursive: true, force: true });
});

const check = Effect.fn(function* (name: string, options: { readonly proofs: boolean }) {
  const source = new URL(name, dir);
  const module = (yield* Effect.promise(() => import(fileURLToPath(source)))) as {
    readonly Counters: never;
    readonly CountersApi: never;
  };
  const report = yield* Native.check(module.Counters, {
    source,
    apis: [module.CountersApi],
    samples: 6,
    ...options,
  });
  // What the engine read is what the code itself does.
  expect(Verify.handlers(module.Counters, (report.samples ?? []) as never).differs).toEqual([]);
  return report;
});

const standings = (report: Native.Report) =>
  Object.fromEntries(report.rules.map((rule) => [rule.name, rule.standing]));

it.effect("a name two files declare is what each file says it is", () =>
  Effect.gen(function* () {
    write({
      "Clash.model.ts": counter(
        `import { canAdd as may, limit as most } from "./clash/rules.ts";
import * as Rules from "./clash/index.ts";
const limit = 1;
const twice = (n) => n;`,
        "may(counter.n)",
        `AtMostThree: (counter) => counter.n <= most && counter.n <= Rules.limit,
    AtMostOne: (counter) => counter.n <= limit,
    TwiceIsSix: (counter) => Rules.twice(counter.n) <= 6 && twice(counter.n) <= 3`,
      ),
      "clash/rules.ts": `// @ts-nocheck
export const limit = 3;
const twice = (n) => n * 2;
export const canAdd = (n) => { const limit = 6; return twice(n) < limit; };
export { twice };
`,
      "clash/index.ts": `export * from "./rules.ts";\n`,
    });
    const wanted = (held: string) => ({
      "Counter.AtMostThree": held,
      "Counter.AtMostOne": "broken",
      "Counter.TwiceIsSix": held,
    });
    expect(standings(yield* check("Clash.model.ts", { proofs: false }))).toEqual(wanted("checked"));
    expect(standings(yield* check("Clash.model.ts", { proofs: true }))).toEqual(wanted("proved"));
  }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect("a function of a package is read, as Node finds it, and only as far as it is used", () =>
  Effect.gen(function* () {
    write({
      "node_modules/@acme/rules/package.json": JSON.stringify({
        name: "@acme/rules",
        type: "module",
        exports: {
          ".": { types: "./types.d.ts", worker: "./wrong.js", default: "./index.js" },
          "./limits/*": "./src/*.js",
        },
      }),
      "node_modules/@acme/rules/index.js": `export { below as canAdd } from "./src/below.js";\n`,
      "node_modules/@acme/rules/wrong.js": `export const canAdd = () => true;\n`,
      "node_modules/@acme/rules/src/below.js": `import { limit } from "./limit.js";
const canAdd = () => { throw new Error("another"); };
export const below = (n) => n < limit;
export const never = () => canAdd();
export class Unread { static { this.x = 1; } }
`,
      "node_modules/@acme/rules/src/limit.js": `export const limit = 3;\n`,
      "Package.model.ts": counter(
        `import { canAdd } from "@acme/rules";
import { limit } from "@acme/rules/limits/limit";`,
        "canAdd(counter.n)",
        `AtMostThree: (counter) => counter.n <= limit,
    AtMostTwo: (counter) => counter.n <= 2`,
      ),
    });
    const wanted = (held: string) => ({
      "Counter.AtMostThree": held,
      "Counter.AtMostTwo": "broken",
    });
    const searched = yield* check("Package.model.ts", { proofs: false });
    expect(searched.unread ?? []).toEqual([]);
    expect(standings(searched)).toEqual(wanted("checked"));
    expect(standings(yield* check("Package.model.ts", { proofs: true }))).toEqual(wanted("proved"));
  }).pipe(Effect.provide(NodeServices.layer)),
);

// Each is a package's file that gives `canAdd`, true below three, some way JavaScript has of
// writing one: read as it runs, or said to be not read. Never read as something else.
const ways: Readonly<Record<string, string>> = {
  "an arrow function": "export const canAdd = (n) => n < 3;",
  "a function declaration": "export function canAdd(n) { return n < 3; }",
  "one declared before what it calls":
    "export function canAdd(n) { return below(n, limit()); }\nfunction below(n, m) { return n < m; }\nfunction limit() { return 3; }",
  "one exported below": "function under(n) { return n < 3; }\nexport { under as canAdd };",
  "one with a default": "export function canAdd(n, most = 3) { return n < most; }",
  "one with a name of its own inside":
    "const limit = 9;\nexport function canAdd(n) { const limit = 3; return n < limit; }",
  "one of an object, named as a list's own is":
    "const Money = { add: (a, b) => a + b };\nexport function canAdd(n) { return Money.add(n, 1) < 4; }",
  "one beside a function with a name of its own":
    "const limit = 3;\nexport const other = (all) => { let sum = 0; for (const limit of all) sum += limit; return sum; };\nexport const canAdd = (n) => n < limit;",
  "a value that is changed": "let limit = 1;\nlimit = 3;\nexport const canAdd = (n) => n < limit;",
  "a value a function changes":
    "let limit = 1;\nconst raise = () => { limit = 3; };\nraise();\nexport function canAdd(n) { return n < limit; }",
  "a list that is added to":
    "const limits = [1];\nlimits.push(3);\nexport const canAdd = (n) => n < limits[limits.length - 1];",
  "a list a function adds to":
    "const limits = [1];\nconst add = () => { limits.push(3); };\nadd();\nexport const canAdd = (n) => n < limits[limits.length - 1];",
  "a list added to by way of another":
    "const limits = [1];\nconst add = (to) => { to.push(3); };\nconst go = () => add(limits);\ngo();\nexport const canAdd = (n) => n < limits[limits.length - 1];",
  "a list added to as another is declared":
    "const limits = [1];\nconst size = limits.push(3);\nexport const canAdd = (n) => n < limits[size - 1];",
  "a value a function changes beside a block's own":
    "let limit = 1;\nconst raise = () => { { let limit = 9; limit = 8; } limit = 3; };\nconst raised = raise();\nexport const canAdd = (n) => n < limit;",
  "a map that is given another entry":
    "const limits = new Map([['a', 1]]);\nconst all = limits.set('a', 3);\nexport const canAdd = (n) => n < limits.get('a');",
  "an object that is written to":
    "const rule = { limit: 1 };\nrule.limit = 3;\nexport const canAdd = (n) => n < rule.limit;",
  "a value a loop changes":
    "let limit = 0;\nfor (const one of [1, 2]) limit += one;\nexport const canAdd = (n) => n < limit;",
  "a default export": "export default (n) => n < 3;\nexport const canAdd = (n) => n < 3;",
  "one of a class":
    "class Rule { static below(n) { return n < 3; } }\nexport const canAdd = Rule.below;",
  "one that throws":
    "export const canAdd = (n) => { if (n > 99) throw new Error('no'); return n < 3; };",
};

it.effect(
  "a function is read as JavaScript runs it, however its file writes it, or is said to be not read",
  () =>
    Effect.gen(function* () {
      const read: Array<string> = [];
      for (const [at, [way, text]] of Object.entries(ways).entries()) {
        write({
          [`node_modules/way${at}/package.json`]: JSON.stringify({
            name: `way${at}`,
            main: "index.js",
            type: "module",
          }),
          [`node_modules/way${at}/index.js`]: `${text}\n`,
          // Another file of the model gives something else under the name.
          "other/other.ts":
            "// @ts-nocheck\nexport const canAdd = () => false;\nexport const other = true;\n",
          [`Way${at}.model.ts`]: counter(
            `import { canAdd } from "way${at}";\nimport { other } from "./other/other.ts";`,
            "canAdd(counter.n) && other",
            "AtMostThree: (counter) => counter.n <= 3, AtMostTwo: (counter) => counter.n <= 2",
          ),
        });
        const report = yield* check(`Way${at}.model.ts`, { proofs: true });
        const stands = standings(report);
        expect(stands["Counter.AtMostTwo"], way).not.toBe("proved");
        if ((report.unread ?? []).length > 0) continue;
        read.push(way);
        // True of the code, and false of it: whether the first is proved is not what is held here.
        expect(["proved", "checked"], way).toContain(stands["Counter.AtMostThree"]);
        expect(stands["Counter.AtMostTwo"], way).toBe("broken");
      }
      expect(read).toEqual(expect.arrayContaining(Object.keys(ways).slice(0, 8)));
    }).pipe(Effect.provide(NodeServices.layer)),
  60_000,
);

// Each is something a schema can hold, by how code makes one: what the engine records is what
// the code does, and a state holding it is one its schema allows.
const values: Readonly<Record<string, readonly [schema: string, made: string]>> = {
  BigDecimal: ["Schema.BigDecimal", 'BigDecimal.fromStringUnsafe("1.50")'],
  Chunk: ["Schema.Chunk(Schema.Int)", "Chunk.make(2, 1)"],
  DateTime: ["Schema.DateTimeUtc", "now"],
  Duration: ["Schema.Duration", "Duration.minutes(2)"],
  HashMap: ["Schema.HashMap(Schema.String, Schema.Int)", 'HashMap.make(["b", 2], ["a", 1])'],
  HashSet: ["Schema.HashSet(Schema.String)", 'HashSet.make("b", "a")'],
  Option: ["Schema.Option(Schema.DateTimeUtc)", "Option.some(now)"],
  Rational: ["Schema.Rational", "Rational.makeUnsafe(1n, 3n)"],
  Result: ["Schema.Result(Schema.Int, Schema.String)", 'Result.fail("no")'],
  Zoned: ["Schema.DateTimeZoned", "DateTime.makeZonedUnsafe(now, { timeZone: 3_600_000 })"],
  bigint: ["Schema.BigInt", "9007199254740993n"],
  nested: [
    "Schema.HashMap(Schema.String, Schema.Struct({ at: Schema.DateTimeUtc, of: Schema.Chunk(Schema.BigDecimal) }))",
    'HashMap.make(["a", { at: now, of: Chunk.make(BigDecimal.fromStringUnsafe("1.5")) }])',
  ],
};

it.effect(
  "a value the library makes is the same one to the engine and to the code",
  () =>
    Effect.gen(function* () {
      const modules = [
        "BigDecimal",
        "Chunk",
        "DateTime",
        "Duration",
        "Effect",
        "HashMap",
        "HashSet",
        "Option",
        "Rational",
        "Result",
      ];
      for (const [name, [schema, made]] of Object.entries(values)) {
        const text = counter(
          modules.map((module) => `import * as ${module} from "effect/${module}";`).join("\n"),
          "counter.n < 2",
          "AtMostTwo: (counter) => counter.n <= 2",
        )
          .replace('"Added", {}', `"Added", { value: ${schema} }`)
          .replace("n: Schema.Int }", `n: Schema.Int, value: Schema.NullOr(${schema}) }`)
          .replace("initial: { n: 0 }", "initial: { n: 0, value: null }")
          .replace("Add: (counter) =>", "Add: (counter, _, { now }) =>")
          .replace("new Added({})", `new Added({ value: ${made} })`)
          .replace(
            "(counter) => ({ n: counter.n + 1 })",
            "(counter, { value }) => ({ n: counter.n + 1, value })",
          );
        write({ [`Value${name}.model.ts`]: text });
        const report = yield* check(`Value${name}.model.ts`, { proofs: false });
        expect(report.unread ?? [], name).toEqual([]);
        expect(standings(report), name).toEqual({ "Counter.AtMostTwo": "checked" });
      }
    }).pipe(Effect.provide(NodeServices.layer)),
  60_000,
);

// Each is a way an event comes to be made without a field its schema fills in.
const fills: Readonly<Record<string, readonly [schema: string, made: string]>> = {
  "a value": ["by: Schema.Int.pipe(Schema.withConstructorDefault(Effect.succeed(2)))", "{}"],
  "a value given as undefined": [
    "by: Schema.Int.pipe(Schema.withConstructorDefault(Effect.succeed(2)))",
    "{ by: undefined }",
  ],
  "one checked after": [
    "by: Schema.Int.pipe(Schema.withConstructorDefault(Effect.succeed(2))).check(Schema.isGreaterThan(0))",
    "{}",
  ],
};

it.effect(
  "a class gives a field left out what its schema says, and one worked out each time is not read",
  () =>
    Effect.gen(function* () {
      const model = (schema: string, made: string) =>
        counter(
          'import * as Effect from "effect/Effect";',
          "counter.n < 4",
          "NotTwo: (counter) => counter.n !== 2, Even: (counter) => counter.n % 2 === 0",
        )
          .replace('"Added", {}', `"Added", { ${schema} }`)
          .replace("new Added({})", `new Added(${made})`)
          .replace(
            "(counter) => ({ n: counter.n + 1 })",
            "(counter, { by }) => ({ n: counter.n + by })",
          );
      for (const [at, [name, [schema, made]]] of Object.entries(fills).entries()) {
        write({ [`Filled${at}.model.ts`]: model(schema, made) });
        const report = yield* check(`Filled${at}.model.ts`, { proofs: true });
        expect(report.unread ?? [], name).toEqual([]);
        expect(standings(report)["Counter.NotTwo"], name).toBe("broken");
        expect(standings(report)["Counter.Even"], name).not.toBe("broken");
      }
      write({
        "Clocked.model.ts": model(
          "by: Schema.Int.pipe(Schema.withConstructorDefault(Effect.sync(() => 2)))",
          "{}",
        ),
      });
      const clocked = yield* check("Clocked.model.ts", { proofs: true });
      expect(standings(clocked)["Counter.NotTwo"]).not.toBe("proved");
      expect((clocked.unread ?? []).length).toBeGreaterThan(0);
    }).pipe(Effect.provide(NodeServices.layer)),
  60_000,
);

// Each is a schema with something to fill in inside it, what its `make` is given, and what is then so of it.
const inside: Readonly<Record<string, readonly [schema: string, given: string, so: string]>> = {
  "a list of them": [
    "Schema.Array(Part)",
    "[{}, { by: 1 }]",
    "held[0].by === 2 && held[1].by === 1",
  ],
  "a list of what is filled in": ["Schema.Array(Two)", "[undefined, 1]", "held[0] === 2"],
  "a list that may be left out": [
    "Schema.optional(Schema.Array(Part))",
    "[{}]",
    "held[0].by === 2",
  ],
  "one or nothing": ["Schema.NullOr(Part)", "{}", "held.by === 2"],
  "a tuple": ["Schema.Tuple([Part, Schema.Int])", "[{}, 1]", "held[0].by === 2"],
  "a tuple with one left out": ["Schema.Tuple([Schema.Int, Two])", "[1]", "held[1] === 2"],
  "a list with one at its end": [
    "Schema.TupleWithRest(Schema.Tuple([Schema.Int]), [Schema.Int, Part])",
    "[1, 2, {}]",
    "held[2].by === 2 && held[1] === 2",
  ],
  "a record": [
    "Schema.Record(Schema.String, Part)",
    "{ x: {}, y: { by: 1 } }",
    "held.x.by === 2 && held.y.by === 1",
  ],
  "a record of what is filled in": [
    "Schema.Record(Schema.String, Two)",
    "{ x: undefined }",
    "held.x === 2",
  ],
  "a record beside fields": [
    "Schema.StructWithRest(Schema.Struct({ n: Schema.Int }), [Schema.Record(Schema.String, Two)])",
    "{ n: 1, x: undefined }",
    "held.x === 2",
  ],
  "one that holds itself": [
    "Tree",
    "{ kids: [{ kids: [] }] }",
    "held.by === 2 && held.kids[0].by === 2",
  ],
  "one of two kinds": ["Either", '{ kind: "a" }', "held.by === 2"],
  "a class": ["Held", "{ b: 1 }", "held.a === 2"],
  "a field that may be left out": [
    "Schema.Struct({ by: Schema.optionalKey(Two) })",
    "{}",
    "held.by === 2",
  ],
  "a field that may be undefined": [
    "Schema.Struct({ by: Schema.optional(Two) })",
    "{}",
    "held.by === undefined",
  ],
};

it.effect(
  "`make` fills in every part of what it is given as the library does, or is said to be not read",
  () =>
    Effect.gen(function* () {
      const read: Array<string> = [];
      for (const [at, [name, [schema, given, so]]] of Object.entries(inside).entries()) {
        const text = counter(
          `import * as Effect from "effect/Effect";
const Two = Schema.Int.pipe(Schema.withConstructorDefault(Effect.succeed(2)));
const Part = Schema.Struct({ by: Two });
const Tree = Schema.Struct({ by: Two, kids: Schema.Array(Schema.suspend(() => Tree)) });
const Either = Schema.Union([Schema.Struct({ kind: Schema.Literal("a"), by: Two }), Schema.Struct({ kind: Schema.Literal("b") })]);
class Held extends Schema.Class("Held")({ a: Two, b: Schema.Int }) {}
const Whole = Schema.Struct({ held: ${schema} });`,
          "counter.n < 2",
          `Is: ({ value }) => value === null || (({ held }) => ${so})(value),
    IsNot: ({ value }) => value === null || !(({ held }) => ${so})(value)`,
        )
          .replace('"Added", {}', '"Added", { value: Schema.Unknown }')
          .replace("n: Schema.Int }", "n: Schema.Int, value: Schema.Unknown }")
          .replace("initial: { n: 0 }", "initial: { n: 0, value: null }")
          .replace("new Added({})", `new Added({ value: Whole.make({ held: ${given} }) })`)
          .replace(
            "(counter) => ({ n: counter.n + 1 })",
            "(counter, { value }) => ({ n: counter.n + 1, value })",
          );
        write({ [`Inside${at}.model.ts`]: text });
        // What the engine makes is held to what the real code does: another value fails the check.
        const report = yield* check(`Inside${at}.model.ts`, { proofs: true });
        expect(standings(report)["Counter.IsNot"], name).not.toBe("proved");
        if ((report.unread ?? []).length > 0) continue;
        read.push(name);
        expect(["proved", "checked"], name).toContain(standings(report)["Counter.Is"]);
        expect(standings(report)["Counter.IsNot"], name).toBe("broken");
      }
      expect(Object.keys(inside).filter((name) => !read.includes(name))).toEqual([
        "a record beside fields",
        "a class",
      ]);
    }).pipe(Effect.provide(NodeServices.layer)),
  60_000,
);

it.effect("`make` fills in what a command leaves out, and keeps what it holds", () =>
  Effect.gen(function* () {
    const file = "Given.model.ts";
    write({
      [file]: counter(
        `import * as Effect from "effect/Effect";
const Two = Schema.Int.pipe(Schema.withConstructorDefault(Effect.succeed(2)));
const Loose = Schema.Struct({ by: Schema.optionalKey(Schema.Literals([2, 4])) });
const Whole = Schema.Struct({ held: Schema.Struct({ by: Two }) });`,
        "counter.n < 2",
        `Even: ({ value }) => value === null || value.held.by % 2 === 0,
    AlwaysTwo: ({ value }) => value === null || value.held.by === 2,
    NeverTwo: ({ value }) => value === null || value.held.by !== 2`,
      )
        .replace("input: { id: Schema.String }", "input: { id: Schema.String, loose: Loose }")
        .replace('"Added", {}', '"Added", { value: Schema.Unknown }')
        .replace("n: Schema.Int }", "n: Schema.Int, value: Schema.Unknown }")
        .replace("initial: { n: 0 }", "initial: { n: 0, value: null }")
        .replace("Add: (counter) =>", "Add: (counter, { loose }) =>")
        .replace("new Added({})", "new Added({ value: Whole.make({ held: loose }) })")
        .replace(
          "(counter) => ({ n: counter.n + 1 })",
          "(counter, { value }) => ({ n: counter.n + 1, value })",
        ),
    });
    const report = yield* check(file, { proofs: true });
    const stands = standings(report);
    expect(["proved", "checked"]).toContain(stands["Counter.Even"]);
    expect(stands["Counter.AlwaysTwo"]).toBe("broken");
    expect(stands["Counter.NeverTwo"]).toBe("broken");
  }).pipe(Effect.provide(NodeServices.layer)),
);

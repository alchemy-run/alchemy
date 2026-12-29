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

it.effect(
  "what a package gives that is not read is said, and is not another's of the same name",
  () =>
    Effect.gen(function* () {
      write({
        "node_modules/unread/package.json": JSON.stringify({ name: "unread", main: "index.js" }),
        "node_modules/unread/index.js": `export function canAdd(n) { return n < 3; }\n`,
        "Unread.model.ts": counter(
          `import { canAdd } from "unread";
import { other } from "./unread/other.ts";`,
          "canAdd(counter.n) && other",
          `AtMostNone: (counter) => counter.n <= 0`,
        ),
        "unread/other.ts": `// @ts-nocheck
export const canAdd = () => false;
export const other = true;
`,
      });
      const report = yield* check("Unread.model.ts", { proofs: true });
      expect(JSON.stringify(report.unread)).toContain("canAdd of unread, which is not declared");
      expect(standings(report)["Counter.AtMostNone"]).not.toBe("proved");
    }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect("an event made without a field its class fills in is not read as one without it", () =>
  Effect.gen(function* () {
    const file = "Filled.model.ts";
    write({
      [file]: counter(
        'import { pipe } from "effect/Function";',
        "counter.n < 4",
        "NotTwo: (counter) => counter.n !== 2",
      )
        .replace(
          'Domain.Event("Added", {})',
          'Domain.Event("Added", { by: pipe(Schema.Int, Schema.withConstructorDefault(Effect.succeed(2))) })',
        )
        .replace(
          "counter) => ({ n: counter.n + 1 })",
          "counter, { by }) => ({ n: counter.n + by })",
        )
        .replace("// @ts-nocheck", '// @ts-nocheck\nimport * as Effect from "effect/Effect";'),
    });
    const report = yield* check(file, { proofs: true });
    expect(standings(report)["Counter.NotTwo"]).not.toBe("proved");
    expect(JSON.stringify(report.unread)).toContain("new Added without by");
  }).pipe(Effect.provide(NodeServices.layer)),
);

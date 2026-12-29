import * as fs from "node:fs";
import * as Native from "@alchemy.run/domain/Native";
import * as Verify from "@alchemy.run/domain/Verify";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { afterAll, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";

// A report is read by whoever writes the model next, and most often that is an agent: it
// implements, verifies, reads what the report says, and changes something. So a message has
// to say what is wrong, where, by what, and what to do. These tests hold every message to
// that three ways: each one every fixture model gets is whole; what it says is true of the
// real code; and doing what it says is what mends it.

const fixtures = new URL("./fixtures/", import.meta.url);
const scratch = new URL("./.messages/", import.meta.url);
afterAll(() => fs.rmSync(scratch, { recursive: true, force: true }));

type Module = Record<string, any>;
const kinds = (module: Module, kind: string): ReadonlyArray<any> =>
  Object.values(module).filter((value) => typeof value === "function" && value.kind === kind);

/** Every model of a file, with its report. */
const reports = (file: URL, limit = 5_000) =>
  Effect.gen(function* () {
    const module = (yield* Effect.promise(() => import(file.pathname))) as Module;
    const out: Array<{ module: Module; model: any; report: Verify.Report }> = [];
    for (const model of Object.values(module)) {
      if (typeof model !== "function" || typeof model.modelName !== "string") continue;
      const apis = Object.values(module).filter(
        (value) => typeof value === "function" && value.model === model,
      ) as never;
      if ((apis as ReadonlyArray<unknown>).length === 0) continue;
      const externals = kinds(module, "ExternalSystem");
      const contexts = kinds(module, "RequestContext");
      const report = yield* Verify.report(model, {
        source: file,
        apis,
        limit,
        cache: false,
        ...(externals.length > 0 ? { externals } : {}),
        ...(contexts.length > 0 ? { contexts } : {}),
      } as never);
      out.push({ module, model, report });
    }
    return out;
  });

/** A model of one aggregate, written to a file of its own. */
const written = (name: string, source: string): URL => {
  fs.mkdirSync(scratch, { recursive: true });
  const file = new URL(`${name}.model.ts`, scratch);
  fs.writeFileSync(
    file,
    `// @ts-nocheck
import * as Domain from "@alchemy.run/domain";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
${source}`,
  );
  return file;
};

/** What is said of each rule in the text: its line, and the lines under it. */
const said = (report: Verify.Report): Record<string, string> => {
  const blocks: Record<string, string> = {};
  let at: string | undefined;
  for (const line of Verify.render(report).split("\n")) {
    const rule = /^ {2}[✓✗–] (\S+): /.exec(line);
    if (rule !== null) blocks[(at = rule[1]!)] = line;
    else if (line === "") at = undefined;
    else if (at !== undefined) blocks[at] += `\n${line}`;
  }
  return blocks;
};

/** The lines of a file of the model a message can point at. */
const linesOf = (file: string): number | undefined => {
  const path = new URL(file.split("/").at(-1)!, fixtures);
  return fs.existsSync(path) ? fs.readFileSync(path, "utf8").split("\n").length : undefined;
};

// What no message may have in it: a value no one can read, the names the engine has for its
// own parts, and code quoted on one side only.
const UNREADABLE = [/undefined undefined/, /\[object /, /NaN:/, /\bTStep|\bExpr\b|\bunread\b/];

it.effect(
  "every rule of every fixture that is not proved says what is wrong, where, and what to do",
  () =>
    Effect.gen(function* () {
      const files = fs.readdirSync(fixtures).filter((file) => file.endsWith(".model.ts"));
      const wrong: Array<string> = [];
      const met = new Set<string>();
      let replayed = 0;
      for (const file of files) {
        for (const { module, model, report } of yield* reports(new URL(file, fixtures))) {
          const text = Verify.render(report);
          const blocks = said(report);
          const say = (rule: string, what: string) =>
            wrong.push(`${file} ${model.modelName} ${rule}: ${what}`);
          for (const line of text.split("\n")) {
            if (UNREADABLE.some((one) => one.test(line))) say("text", line);
            if ((line.match(/`/g) ?? []).length % 2 === 1) say("text", `an odd quote: ${line}`);
          }
          const placed = (rule: string, at: Native.At | undefined) => {
            if (at === undefined) return;
            const lines = linesOf(at.file);
            // A line of the library is no line its reader can change.
            if (lines === undefined || at.line < 1 || at.line > lines)
              say(rule, `it points at ${at.file}:${at.line}, which is no line of the model`);
          };
          for (const rule of report.rules) {
            if (["proved", "reached"].includes(rule.standing)) continue;
            const why = rule.why;
            if (why === undefined) {
              say(rule.name, `${rule.standing}, and says nothing of why`);
              continue;
            }
            met.add(why.reason);
            if (why.fixes.length === 0) say(rule.name, `${why.reason}, and nothing to do`);
            for (const fix of why.fixes)
              if (fix.fix === "rewrite" && (fix.instead ?? "") === "")
                say(rule.name, "a rewrite that does not say to what");
            const block = blocks[rule.name] ?? "";
            if (!/ to (fix|prove|reach|run) it: \S| the same code stops it as \S/.test(block))
              say(rule.name, `the text says nothing to do:\n${block}`);
            // What is said to do is read on its own, so it names the rule it is of.
            for (const line of block.split("\n"))
              if (/^ +(to \w+ it|or): .*\bthe rule\b/.test(line))
                say(rule.name, `it does not name the rule: ${line}`);
            if (
              why.fixes.some((fix) => fix.fix === "relax") &&
              !block.includes(`if the business allows this, ${rule.name} says too much`)
            )
              say(rule.name, `it does not name the rule to change:\n${block}`);
            placed(rule.name, why.at);
            placed(rule.name, why.rule);
            for (const fix of why.fixes) if ("at" in fix) placed(rule.name, fix.at);
            if (rule.standing !== "broken") continue;
            // What is said to do names a command or a reaction, never what was sent as it was sent.
            if (/ (fix it|or): .*\{"/.test(block)) say(rule.name, `it names no step:\n${block}`);
            const last = rule.trace.at(-1)?.trim() ?? "";
            const [first] = why.fixes;
            const wanted =
              rule.kind === "eventually"
                ? "settle"
                : /^[↳⇄⟳⏲⏱]/.test(last)
                  ? "react"
                  : last === ""
                    ? undefined
                    : "refuse";
            const operator = (model.rewrites ?? []).length > 0 || first?.fix === "react";
            if (wanted !== undefined && first?.fix !== wanted && !(wanted === "refuse" && operator))
              say(rule.name, `it ends in "${last}", and is told to ${first?.fix}`);
            if (why.reason !== "broken") say(rule.name, `it is broken, and says ${why.reason}`);
            if (why.after === undefined) say(rule.name, "it does not say what is left");
            // What an aggregate's rule is said to be false of, it is false of in the real code.
            if (rule.kind !== "aggregate" || why.state === undefined) continue;
            const [of, name] = rule.name.split(".") as [string, string];
            const holds = (model.aggregates as ReadonlyArray<any>).find(
              (one) => one.aggregateName === of,
            )?.definition.invariants?.[name];
            const plain = JSON.stringify([why.after, why.state]);
            if (holds === undefined || /\$|null/.test(plain)) continue;
            replayed++;
            if (holds(why.after)) say(rule.name, `it holds of ${JSON.stringify(why.after)}`);
            if (!holds(why.state)) say(rule.name, `it was false of ${JSON.stringify(why.state)}`);
          }
          for (const one of report.notRun) {
            if (one.instead === "") say(one.code, "it did not run, and nothing is said to do");
            if (one.kind !== "left-out" && one.line === undefined)
              say(one.code, "it did not run, and is nowhere");
            if (one.line !== undefined) placed(one.code, { file: one.file!, line: one.line });
            if (!text.includes(one.instead)) say(one.code, "the text leaves out what to do");
          }
        }
      }
      expect(wrong).toEqual([]);
      // The fixtures come to each kind of thing a report says, so none is passed by default.
      expect([...met].sort()).toEqual([
        "broken",
        "not-followed",
        "not-inductive",
        "not-run",
        "order-matters",
        "starts-false",
        "unreached",
      ]);
      expect(replayed).toBeGreaterThan(20);
    }).pipe(Effect.provide(NodeServices.layer)),
  600_000,
);

/** A rule a proof does not follow, what it is told, and the rule written as it is told. */
interface Pair {
  readonly before: string;
  readonly told: string;
  readonly after: string;
}

const PAIRS: Record<string, Pair> = {
  Divide: {
    before: "(s) => s.total / 2 >= 0",
    told: "multiply the other side",
    after: "(s) => s.total >= 2 * 0",
  },
  Destructure: {
    before: "(s) => { const [first] = s.list; return first === undefined || first >= 1 }",
    told: "list.every(",
    after: "(s) => s.list.every((item) => item >= 1)",
  },
  FindIndex: {
    before: "(s) => s.list.findIndex((item) => item < 1) === -1",
    told: "list.some(",
    after: "(s) => !s.list.some((item) => item < 1)",
  },
  IndexOf: {
    before: "(s) => s.list.indexOf(0) === -1",
    told: "list.includes(item)",
    after: "(s) => !s.list.includes(0)",
  },
  Most: {
    before: "(s) => Math.max(...s.list, 0) <= 100",
    told: "list.every((item) => item <= n)",
    after: "(s) => s.list.every((item) => item <= 100)",
  },
  Reduce: {
    before: "(s) => s.list.reduce((most, item) => (item > most ? item : most), 0) <= 100",
    told: "list.every(",
    after: "(s) => s.list.every((item) => item <= 100)",
  },
  Loop: {
    before:
      "(s) => { let most = 0; for (const item of s.list) if (item > most) most = item; return most <= 100 }",
    told: "use `every`",
    after: "(s) => s.list.every((item) => item <= 100)",
  },
  Values: {
    before: "(s) => Object.values({ a: s.total, b: 1 }).every((value) => value >= 0)",
    told: "name the fields",
    after: "(s) => [s.total, 1].every((value) => value >= 0)",
  },
  Computed: {
    before: "(s) => ({ [`k${s.total}`]: 1 })[`k${s.total}`] === 1",
    told: "write the field's name out",
    after: "(s) => ({ k: 1 }).k === 1",
  },
  Join: {
    before: '(s) => s.list.join(",") !== "0"',
    told: "list.includes(item)",
    after: "(s) => !s.list.includes(0)",
  },
  Split: {
    before: '(s) => s.name.split("x").length === 1',
    told: "text.includes(other)",
    after: '(s) => !s.name.includes("x")',
  },
  Regex: {
    before: "(s) => !/^x/.test(s.name)",
    told: "text.startsWith(other)",
    after: '(s) => !s.name.startsWith("x")',
  },
  // What no row knows is told to keep the answer in the state, which is always followed.
  Other: {
    before: "(s) => s.name.padStart(9).length >= 9",
    told: "keep it in a field of the state",
    after: "(s) => s.padded >= 9",
  },
  // And what the engine does not run at all is told the same way.
  Bits: {
    before: "(s) => (s.total | 0) >= 0",
    told: "keep each flag in a field of its own",
    after: "(s) => s.flag",
  },
  Sorted: {
    before: "(s) => [...s.list].sort((a, b) => a - b)[0] !== 0",
    told: "list.every(",
    after: "(s) => s.list.every((item) => item !== 0)",
  },
  Json: {
    before: '(s) => JSON.stringify(s.total) !== "-1"',
    told: "compare the fields themselves",
    after: "(s) => s.total !== -1",
  },
  From: {
    before: "(s) => Array.from(s.list).every((item) => item >= 1)",
    told: "`[...items]`",
    after: "(s) => [...s.list].every((item) => item >= 1)",
  },
};

const pairs = (which: "before" | "after") => `
const Item = Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 100 }));
const Name = Schema.Literals(["ab", "cd-e"]);
export class Got extends Domain.Event("Got", { item: Item, name: Name }) {}
export class Get extends Domain.Command("Get", {
  input: { id: Schema.String, item: Item, name: Name }, events: [Got],
}) {}
export class Box extends Domain.Aggregate("Box", {
  id: Schema.String,
  state: Schema.Struct({
    list: Schema.Array(Schema.Int), total: Schema.Int, padded: Schema.Int,
    flag: Schema.Boolean, name: Schema.String,
  }),
  initial: { list: [], total: 0, padded: 9, flag: true, name: "" },
  commands: [Get],
  keyOf: (cmd) => cmd.id,
  decide: { Get: (s, { item, name }) => (s.total > 1000 ? [] : [new Got({ item, name })]) },
  evolve: {
    Got: (s, { item, name }) => ({
      ...s, list: [...s.list, item], total: s.total + item, padded: 9, name,
    }),
  },
  invariants: {
${Object.entries(PAIRS)
  .map(([name, pair]) => `    ${name}: ${pair[which]},`)
  .join("\n")}
  },
}) {}
export class Boxes extends Domain.Model("Boxes", { aggregates: [Box] }) {}
export class BoxesApi extends Domain.Api("BoxesApi", {
  model: Boxes, commands: ["Get"], views: [], streams: [], queries: [],
}) {}
`;

it.effect(
  "a rule a proof does not follow is told what to write, and written so it is proved",
  () =>
    Effect.gen(function* () {
      const [before] = yield* reports(written("Before", pairs("before")), 500);
      const told = Object.fromEntries(
        before!.report.rules.map((rule) => [
          rule.name.split(".")[1]!,
          rule.why?.fixes.map((fix) => (fix.fix === "rewrite" ? fix.instead : fix.fix)).join("; "),
        ]),
      );
      for (const [name, pair] of Object.entries(PAIRS))
        expect(told[name], `${name}: ${pair.before}`).toContain(pair.told);
      const [after] = yield* reports(written("After", pairs("after")), 500);
      expect(
        after!.report.rules.filter((rule) => rule.standing !== "proved").map((rule) => rule.name),
      ).toEqual([]);
    }).pipe(Effect.provide(NodeServices.layer)),
  240_000,
);

/** A purse that is overdrawn, and one told what the report says. */
const purse = (spend: string, invariants = "NeverOverdrawn: (purse) => purse.balance >= 0,") => `
const Amount = Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 100 }));
export class Spent extends Domain.Event("Spent", { amount: Amount }) {}
export class Added extends Domain.Event("Added", { amount: Amount }) {}
export class NotEnough extends Domain.Rejection("NotEnough", {}) {}
export class Add extends Domain.Command("Add", {
  input: { id: Schema.String, amount: Amount }, events: [Added],
}) {}
export class Spend extends Domain.Command("Spend", {
  input: { id: Schema.String, amount: Amount }, events: [Spent], rejections: [NotEnough],
}) {}
export class Purse extends Domain.Aggregate("Purse", {
  id: Schema.String,
  state: Schema.Struct({ balance: Schema.Int }),
  initial: { balance: 0 },
  commands: [Add, Spend],
  keyOf: (cmd) => cmd.id,
  decide: {
    Add: (_, { amount }) => [new Added({ amount })],
    Spend: ${spend},
  },
  evolve: {
    Added: (purse, { amount }) => ({ balance: purse.balance + amount }),
    Spent: (purse, { amount }) => ({ balance: purse.balance - amount }),
  },
  invariants: { ${invariants} },
}) {}
export class Purses extends Domain.Model("Purses", { aggregates: [Purse] }) {}
export class PursesApi extends Domain.Api("PursesApi", {
  model: Purses, commands: ["Add", "Spend"], views: [], streams: [], queries: [],
}) {}
`;

it.effect(
  "a broken rule says what was held, what is left, and whose command to refuse: refused, it is proved",
  () =>
    Effect.gen(function* () {
      const file = written("Overdrawn", purse("(_, { amount }) => [new Spent({ amount })]"));
      const report = (yield* reports(file))[0]!.report;
      const line = (text: string) =>
        fs
          .readFileSync(file, "utf8")
          .split("\n")
          .findIndex((one) => one.includes(text)) + 1;
      const rule = report.rules[0]!;
      expect(rule.standing).toBe("broken");
      expect(rule.why).toMatchObject({
        reason: "broken",
        by: "Spend",
        way: "records Spent",
        id: "purse-1",
        state: { balance: 0 },
        after: { balance: -1 },
        rule: {
          file: "Overdrawn.model.ts",
          line: line("NeverOverdrawn:"),
          code: "(purse) => purse.balance >= 0",
        },
      });
      expect(rule.why!.fixes).toMatchObject([
        { fix: "refuse", command: "Spend", by: "Purse", at: { line: line("    Spend: ") } },
        { fix: "relax", at: { line: line("NeverOverdrawn:") } },
      ]);
      const [mended] = yield* reports(
        written(
          "Refused",
          purse(
            "(purse, { amount }) => (amount > purse.balance ? new NotEnough() : [new Spent({ amount })])",
          ),
        ),
      );
      expect(mended!.report.rules.map((one) => one.standing)).toEqual(["proved"]);
    }).pipe(Effect.provide(NodeServices.layer)),
  120_000,
);

it.effect(
  "a state that is reached is not told to be ruled out, and one input is said to try",
  () =>
    Effect.gen(function* () {
      const found = yield* reports(new URL("Forget.model.ts", fixtures));
      const reached = found
        .flatMap(({ report }) => report.rules)
        .filter((rule) => rule.standing === "checked" && rule.why?.reached === true);
      expect(reached.map((rule) => rule.name)).toEqual(["Patron.ForgottenOnlyWhenAsked"]);
      for (const rule of reached) {
        expect(rule.why!.fixes.some((fix) => fix.fix === "declare" && fix.rule === undefined)).toBe(
          false,
        );
        expect(["try", "rewrite"]).toContain(rule.why!.fixes[0]!.fix);
      }
    }).pipe(Effect.provide(NodeServices.layer)),
  120_000,
);

it.effect(
  "one line that stops every rule of an aggregate is explained once",
  () =>
    Effect.gen(function* () {
      const [stopped] = yield* reports(
        written(
          "Stopped",
          purse(
            "(purse, { amount }) => (`${amount}`.padStart(purse.balance).length > 3 ? new NotEnough() : [])",
            "A: (purse) => purse.balance >= 0, B: (purse) => purse.balance >= -1,",
          ),
        ),
      );
      const report = stopped!.report;
      const text = said(report);
      expect(text["Purse.A"]).toContain("the proof stops in Spend: Stopped.model.ts:");
      expect(text["Purse.B"]).toContain("the same code stops it as Purse.A: change that first");
      // As data each rule says it whole: whoever reads one need not find another.
      for (const rule of report.rules) expect(rule.why!.at!.file).toBe("Stopped.model.ts");
    }).pipe(Effect.provide(NodeServices.layer)),
  120_000,
);

it.effect(
  "a model that can not be read says what is missing, and where to write it",
  () =>
    Effect.gen(function* () {
      const whole = purse("(_, { amount }) => [new Spent({ amount })]");
      const file = written("Whole", whole);
      const module = (yield* Effect.promise(() => import(file.pathname))) as Module;
      const failed = (source: URL, options: object = {}) =>
        Native.check(module.Purses, {
          source,
          apis: [module.PursesApi],
          cache: false,
          ...options,
        } as never).pipe(
          Effect.flip,
          Effect.map((error) => error.reason),
        );
      const elsewhere = written("Elsewhere", "export const nothing = 1;");
      expect(yield* failed(elsewhere)).toMatch(/Elsewhere.* declares no \w+: pass the file/);
      const bare = written("Bare", whole.replace(/ {2}evolve: \{[\s\S]*?\n {2}\},\n/, ""));
      expect(yield* failed(bare)).toContain("write `evolve: { … }` in its definition");
      expect(yield* failed(file, { binary: "/nowhere/symbolic" })).toContain(
        "Leave both out to use the one that is installed",
      );
    }).pipe(Effect.provide(NodeServices.layer)),
  60_000,
);

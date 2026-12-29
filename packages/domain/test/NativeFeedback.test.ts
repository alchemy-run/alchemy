import * as fs from "node:fs";
import * as Native from "@alchemy.run/domain/Native";
import * as Verify from "@alchemy.run/domain/Verify";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { afterAll, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Feedback from "./fixtures/Feedback.model.ts";

// What a report says of a rule that is not plainly proved is something to act on: a rule to
// declare, a field to bound, code to write another way. Each case here is one model that
// lands in it, and each thing the report gives is done: the rule it names is pasted into the
// model's file, and the model is verified again.

const fixtures = new URL("./fixtures/", import.meta.url);
/** Where a model's file is written again with what a report said to change. */
const scratch = new URL("./.feedback/", import.meta.url);

afterAll(() => fs.rmSync(scratch, { recursive: true, force: true }));

/** Every way of proving but the one that has the solver find what a rule rests on. */
const STEPS = [
  "own",
  "relations",
  "whole",
  "each",
  "across",
  "tally",
  "earned",
  "settled",
  "kinds",
  "decisions",
];

type Options = Omit<Native.Options, "source" | "apis">;

/** One model of a fixture file, with the Api that serves it. */
const check = (file: URL, model: string, options: Options = {}) =>
  Effect.gen(function* () {
    const module = (yield* Effect.promise(() => import(file.pathname))) as Record<string, never>;
    const report = yield* Native.check(module[model]!, {
      source: file,
      apis: [module[`${model}Api`]!],
      cache: false,
      ...options,
    });
    expect(report.unread ?? []).toEqual([]);
    expect(report.refuted ?? []).toEqual([]);
    return {
      report,
      module: module as Record<string, unknown>,
      rules: Object.fromEntries(report.rules.map((rule) => [rule.name, rule])),
    };
  });

/**
 * A fixture's file written again with something changed, as whoever read the report would
 * change it: it is a file of its own, read and verified as any model's is.
 */
const edited = (file: string, name: string, change: (source: string) => string): URL => {
  const source = fs.readFileSync(new URL(file, fixtures), "utf8");
  const changed = change(source);
  expect(changed, `${name}: the change was made`).not.toBe(source);
  fs.mkdirSync(scratch, { recursive: true });
  const written = new URL(`${name}.model.ts`, scratch);
  fs.writeFileSync(written, changed);
  return written;
};

/** A rule pasted under an aggregate's `invariants`, as a report gives it. */
const declare = (aggregate: string, name: string, rule: string) => (source: string) => {
  const opens = `Domain.Aggregate("${aggregate}", {`;
  const from = source.indexOf(opens);
  if (from < 0) return source;
  const ends = source.indexOf("\n}) {}", from);
  const found = source.indexOf("invariants: {", from);
  // An aggregate that declares none is given the block too.
  if (found < 0 || found > ends) {
    const at = from + opens.length;
    return `${source.slice(0, at)}\n  invariants: { ${name}: ${rule} },${source.slice(at)}`;
  }
  const at = found + "invariants: {".length;
  return `${source.slice(0, at)}\n    ${name}: ${rule},${source.slice(at)}`;
};

interface Definition {
  readonly initial: object;
  readonly decide: Record<string, (state: never, command: never) => unknown>;
  readonly evolve: Record<string, (state: never, event: never) => object>;
  readonly invariants: Record<string, (state: never) => boolean>;
}

const definitionOf = (aggregate: unknown) =>
  (aggregate as { readonly definition: Definition }).definition;

/**
 * What the real code makes of a state and a command a report names: the rule holds of the
 * state, and no longer does once the command is handled.
 */
const breaksForReal = (
  aggregate: unknown,
  rule: string,
  example: Native.Example,
  // What the solver left unnamed is anything: these are the fields it did not say.
  rest: object = {},
) => {
  const real = definitionOf(aggregate);
  const state = { ...real.initial, ...rest, ...example.state } as never;
  const command = { _tag: example.by, ...example.input } as never;
  expect(real.invariants[rule]!(state), `${rule} holds of the state named`).toBe(true);
  const events = real.decide[example.by!]!(state, command) as ReadonlyArray<{ _tag: string }>;
  expect(example.way).toBe(`records ${events.map((event) => event._tag).join(", ")}`);
  let after = state as object;
  for (const event of events) after = real.evolve[event._tag]!(after as never, event as never);
  expect(real.invariants[rule]!(after as never), `${rule} is broken by the step named`).toBe(false);
};

it.effect(
  "a rule proved with a rule nobody declared names it, and declaring it pins the proof",
  () =>
    Effect.gen(function* () {
      const file = new URL("Feedback.model.ts", fixtures);
      const { rules, module } = yield* check(file, "Wallets");
      const proved = rules["Wallet.NeverOverdrawn"]!;
      expect(proved.standing).toBe("proved");
      // Three things were tried of a wallet and kept. The proof needs one, and names that one.
      expect(proved.inferred).toEqual([
        {
          aggregate: "Wallet",
          name: "HeldIsNotAboveBalance",
          rule: "(wallet) => wallet.held <= wallet.balance",
          from: "guess",
          without: {
            by: "Spend",
            way: "records Spent",
            state: expect.any(Object),
            input: expect.any(Object),
          },
        },
      ]);
      // Without it the rule breaks from a state the real code breaks it from too.
      breaksForReal(module.Wallet, "NeverOverdrawn", proved.inferred![0]!.without!);

      // Pasted as it is given, the proof stands and leans on nothing.
      const { name, rule } = proved.inferred![0]!;
      const pinned = yield* check(
        edited("Feedback.model.ts", "Wallets.pinned", declare("Wallet", name!, rule!)),
        "Wallets",
      );
      expect(
        pinned.report.rules.map((one) => [one.name, one.standing, one.inferred, one.why]),
      ).toEqual([
        ["Wallet.HeldIsNotAboveBalance", "proved", undefined, undefined],
        ["Wallet.NeverOverdrawn", "proved", undefined, undefined],
      ]);

      // The same rule said of another kind of state is named the same way.
      const jobs = yield* check(file, "Jobs");
      const done = jobs.rules["Job.ADoneJobHasPages"]!;
      expect(done.inferred).toEqual([
        {
          aggregate: "Job",
          name: "ADoneJobHasPagesOfAsked",
          rule: '(job) => job._tag !== "Asked" || job.pages > 0',
          from: "kind",
          without: expect.objectContaining({ by: "Print", way: "records Printed" }),
        },
      ]);
      const kept = yield* check(
        edited(
          "Feedback.model.ts",
          "Jobs.pinned",
          declare("Job", done.inferred![0]!.name!, done.inferred![0]!.rule!),
        ),
        "Jobs",
      );
      expect(kept.report.rules.map((one) => [one.name, one.standing, one.inferred])).toEqual([
        ["Job.ADoneJobHasPagesOfAsked", "proved", undefined],
        ["Job.ADoneJobHasPages", "proved", undefined],
      ]);

      // A report says it under the rule, as a line to paste.
      const rendered = Verify.render(
        yield* Verify.report(module.Wallets as never, {
          source: file,
          apis: [module.WalletsApi as never],
          cache: false,
        }),
      );
      expect(rendered).toContain(
        [
          "  ✓ Wallet.NeverOverdrawn: proved, assuming 1 inferred rule",
          "      ▸ inferred  HeldIsNotAboveBalance: (wallet) => wallet.held <= wallet.balance",
          "        without it, Spend, where it records Spent, breaks the rule from ",
        ].join("\n"),
      );
      expect(rendered).toContain("        declare it under Wallet's invariants to pin the proof");
    }).pipe(Effect.provide(NodeServices.layer)),
  240_000,
);

it.effect(
  "what the solver found a rule rests on is written out, holds, and pins the proof",
  () =>
    Effect.gen(function* () {
      const file = new URL("Stride.model.ts", fixtures);
      const { rules, module } = yield* check(file, "Strides");
      const proved = rules["Stride.NeverOnFive"]!;
      expect(proved.standing).toBe("proved");
      expect(proved.inferred).toHaveLength(1);
      const found = proved.inferred![0]!;
      expect(found).toMatchObject({ aggregate: "Stride", from: "solver" });
      expect(found.name).toBeUndefined();
      // What it wrote is the solver's own wording, and another solver words it otherwise:
      // what is held to is that it is a rule of the state, true wherever the walker comes.
      expect(found.rule).toMatch(/^\(stride\) => /);
      const holds = new Function(`return ${found.rule}`)() as (state: { at: number }) => boolean;
      const real = definitionOf(module.Stride);
      let at = real.initial as { at: number };
      for (let step = 0; step < 100; step++) {
        expect(holds(at), `the solver's rule holds at ${at.at}`).toBe(true);
        at = real.evolve.Stepped!(at as never, {} as never) as { at: number };
      }
      // Without it, the rule breaks from a state the real code breaks it from.
      breaksForReal(module.Stride, "NeverOnFive", found.without!);

      // Declared, the rule is proved by the ways that ask one step at a time, with the
      // solver's search left out, and leans on nothing.
      const pinned = yield* check(
        edited(
          "Stride.model.ts",
          "Strides.pinned",
          declare("Stride", "WhatTheSolverFound", found.rule!),
        ),
        "Strides",
        { passes: STEPS },
      );
      for (const name of ["Stride.WhatTheSolverFound", "Stride.NeverOnFive"])
        expect([name, pinned.rules[name]?.standing, pinned.rules[name]?.inferred]).toEqual([
          name,
          "proved",
          undefined,
        ]);

      // So is a simpler rule that implies it, which is what to write.
      const refined = yield* check(
        edited(
          "Stride.model.ts",
          "Strides.refined",
          declare("Stride", "AlwaysEven", "(stride) => stride.at % 2 === 0"),
        ),
        "Strides",
        { passes: STEPS },
      );
      expect(refined.rules["Stride.NeverOnFive"]).toEqual({
        name: "Stride.NeverOnFive",
        kind: "aggregate",
        standing: "proved",
      });
      // One that is true and says too little leaves the proof on the solver.
      const weak = yield* check(
        edited(
          "Stride.model.ts",
          "Strides.weak",
          declare("Stride", "NeverBelowTen", "(stride) => stride.at >= -10"),
        ),
        "Strides",
      );
      expect(weak.rules["Stride.NeverOnFive"]?.inferred?.[0]?.from).toBe("solver");

      const rendered = Verify.render(
        yield* Verify.report(module.Strides as never, {
          source: file,
          apis: [module.StridesApi as never],
          cache: false,
        }),
      );
      expect(rendered).toContain(
        "  ✓ Stride.NeverOnFive: proved, resting on a rule the solver found\n      ▸ solver found  (stride) => ",
      );
      expect(rendered).toContain("another solver may word it otherwise: refine it");
    }).pipe(Effect.provide(NodeServices.layer)),
  240_000,
);

it.effect(
  "a rule one step does not keep says the state, whether it is reached, and what to declare",
  () =>
    Effect.gen(function* () {
      // A clock that counts in twos and stops at twenty: the search reaches every model
      // there is, and seven is none of them.
      const file = new URL("Brim.model.ts", fixtures);
      const { rules, module, report } = yield* check(file, "Bar", { passes: STEPS });
      const open = rules["Clock.NeverSeven"]!;
      expect(open.standing).toBe("checked");
      expect(open.why).toEqual({
        reason: "not-inductive",
        by: "Tick",
        way: "records Ticked",
        state: { count: 5 },
        input: { id: "" },
        reached: false,
        seen: { count: { values: [0, 2, 4, 6, 8, 10, 12, 14, 16, 18, 20] } },
        searched: { states: report.states, complete: true },
        tried: [
          { name: "CountIsNotBelowNothing", rule: "(clock) => clock.count >= 0", kept: true },
        ],
        fixes: [
          { fix: "declare", aggregate: "Clock", excludes: { count: 5 } },
          { fix: "search", option: "depth" },
        ],
      });
      breaksForReal(module.Clock, "NeverSeven", open.why!);
      // The values it held say what to declare: it is always even.
      const even = yield* check(
        edited(
          "Brim.model.ts",
          "Bar.even",
          declare("Clock", "AlwaysEven", "(clock) => clock.count % 2 === 0"),
        ),
        "Bar",
        { passes: STEPS },
      );
      expect([
        even.rules["Clock.NeverSeven"]?.standing,
        even.rules["Clock.NeverSeven"]?.why,
      ]).toEqual(["proved", undefined]);

      // A walker with no end: the search stops where it was told to, and does not say the
      // state is never reached. Searching further breaks the rule.
      const paces = yield* check(new URL("Stride.model.ts", fixtures), "Paces", { depth: 3 });
      const paced = paces.rules["Pacer.NeverOnAThousand"]!;
      expect(paced.why).toMatchObject({
        reason: "not-inductive",
        by: "Pace",
        state: { at: 999 },
        seen: { at: { values: [0, 1, 2, 3] } },
        searched: { complete: false, depth: 3 },
      });
      expect(paced.why!.reached).toBeUndefined();
      expect(paced.why!.fixes).toContainEqual({ fix: "search", option: "depth" });
      const far = yield* check(new URL("Stride.model.ts", fixtures), "Paces");
      expect(far.rules["Pacer.NeverOnAThousand"]?.standing).toBe("broken");

      // A rule of the model is of many instances: the state one command was given says
      // nothing by being reached, and it is not said to be.
      const plots = yield* Native.check(Feedback.Plots, {
        source: new URL("Feedback.model.ts", fixtures),
        apis: [Feedback.PlotsApi],
        cache: false,
      });
      const few = plots.rules.find((rule) => rule.name === "FewPlots")!;
      expect(few.why).toMatchObject({ reason: "not-inductive", by: "Grow" });
      expect([few.why!.reached, few.why!.seen]).toEqual([undefined, undefined]);

      const rendered = Verify.render(
        yield* Verify.report(module.Bar as never, {
          source: file,
          apis: [module.BarApi as never],
          cache: false,
          passes: STEPS,
        }),
      );
      expect(rendered).toContain(
        [
          "  ✓ Clock.NeverSeven: checked, not proved: one step does not keep it",
          '      ▸ fails from  count = 5, by Tick with id = "", where it records Ticked',
          "        that state is not reached: the search reached every model its values make (128), and it is none of them",
          "        in the search, count was 0, 2, 4, 6, 8, 10, 12, 14, 16, 18, 20",
          "        no inferred rule rules it out: these hold, and allow it: (clock) => clock.count >= 0",
          "        to prove it: declare a rule of Clock that rules that state out",
        ].join("\n"),
      );
    }).pipe(Effect.provide(NodeServices.layer)),
  240_000,
);

it.effect(
  "each other reason a rule is not proved names what to change, and changing it proves the rule",
  () =>
    Effect.gen(function* () {
      const file = new URL("Feedback.model.ts", fixtures);

      // A whole number a command can take past the ones held exactly: the field, and the check.
      const boards = yield* check(file, "Boards", { strict: true });
      const loose = boards.rules["Board.PointsNeedPlays"]!;
      expect(loose.standing).toBe("checked");
      expect(loose.why).toEqual({
        reason: "unbounded-whole-number",
        by: "Score",
        way: "records Scored",
        fixes: [
          {
            fix: "bound",
            command: "Score",
            field: "points",
            check: "Schema.isLessThanOrEqualTo(4294967296)",
          },
          {
            fix: "rewrite",
            instead: "refuse in `decide` what would take a whole number past a limit",
          },
        ],
      });
      const bound = loose.why!.fixes[0] as Extract<Native.Fix, { fix: "bound" }>;
      const bounded = yield* check(
        edited("Feedback.model.ts", "Boards.bounded", (source) =>
          source.replace(
            `input: { id: Schema.String, ${bound.field}: Schema.Int },`,
            `input: { id: Schema.String, ${bound.field}: Schema.Int.check(${bound.check}) },`,
          ),
        ),
        "Boards",
        { strict: true },
      );
      expect(bounded.rules["Board.PointsNeedPlays"]?.standing).toBe("proved");

      // Code a proof does not follow: where it is, and what to write.
      const strides = yield* check(new URL("Stride.model.ts", fixtures), "Strides");
      expect(strides.rules["Tag.NeverLong"]?.why).toEqual({
        reason: "not-followed",
        at: { file: "Stride.model.ts", line: 43, code: "/" },
        fixes: [
          {
            fix: "rewrite",
            at: { file: "Stride.model.ts", line: 43, code: "/" },
            instead: expect.stringContaining("dividing is not followed"),
          },
        ],
      });

      // A rule that is false of where an instance starts.
      const lamps = yield* check(file, "Lamps");
      expect(lamps.rules["Lamp.ALampIsLit"]).toMatchObject({
        standing: "checked",
        why: { reason: "starts-false", fixes: [{ fix: "initial", aggregate: "Lamp" }] },
      });
      const lit = yield* check(
        edited("Feedback.model.ts", "Lamps.lit", (source) =>
          source.replace("initial: { lit: false },", "initial: { lit: true },"),
        ),
        "Lamps",
      );
      expect(lit.rules["Lamp.ALampIsLit"]?.standing).toBe("proved");

      // Every reason is one of the kinds a reader is told of, and comes with something to do.
      for (const rule of [
        loose,
        strides.rules["Tag.NeverLong"]!,
        lamps.rules["Lamp.ALampIsLit"]!,
      ]) {
        expect(rule.unproved).toBeDefined();
        expect(rule.why!.fixes.length).toBeGreaterThan(0);
      }
    }).pipe(Effect.provide(NodeServices.layer)),
  240_000,
);

it.effect(
  "what the model says can happen and is not reached says what was sent, and code not run says what to write",
  () =>
    Effect.gen(function* () {
      const file = new URL("Feedback.model.ts", fixtures);
      const bells = yield* Verify.report(Feedback.Bells, {
        source: file,
        apis: [Feedback.BellsApi],
        cache: false,
      });
      const unreached = bells.rules.find(
        (rule) => rule.name === "Bells.ABellIsRungFiveHundredTimes",
      )!;
      expect(unreached.standing).toBe("unreached");
      expect(unreached.why).toEqual({
        reason: "unreached",
        searched: { states: bells.search.states, complete: true },
        sent: [{ name: "Ring", fields: { id: ["bell-1", "bell-2"], times: [1, 1000] } }],
        fixes: [{ fix: "search", option: "values" }],
      });
      expect(Verify.render(bells)).toContain(
        [
          "  – Bells.ABellIsRungFiveHundredTimes: not reached",
          "      the search reached every model its values make (9), and none makes it",
          '      tried Ring with id = "bell-1" | "bell-2", times = 1 | 1000',
          "        to reach it: name the values that make it with `values`",
        ].join("\n"),
      );
      // Named the value that makes it, the search reaches it.
      const given = yield* Verify.report(Feedback.Bells, {
        source: file,
        apis: [Feedback.BellsApi],
        cache: false,
        values: { times: [1, 500] },
      });
      expect(
        given.rules.find((rule) => rule.name === "Bells.ABellIsRungFiveHundredTimes")?.standing,
      ).toBe("reached");

      const letters = yield* Verify.report(Feedback.Letters, {
        source: file,
        apis: [Feedback.LettersApi],
        cache: false,
      });
      expect(letters.notRun).toEqual([
        {
          file: "Feedback.model.ts",
          line: expect.any(Number),
          code: "the operator **",
          kind: "unsupported",
          instead: "multiply it out, a * a",
        },
      ]);
      const line = fs
        .readFileSync(file, "utf8")
        .split("\n")
        .findIndex((text) => text.includes("2 ** cmd.mark.length"));
      expect(letters.notRun[0]!.line).toBe(line + 1);
      expect(Verify.render(letters)).toContain(
        `It did not run\n  - Feedback.model.ts:${line + 1}: the operator **\n      instead: multiply it out, a * a`,
      );
    }).pipe(Effect.provide(NodeServices.layer)),
  240_000,
);

/** The aggregate of a fixture module that is known by this name. */
const aggregateOf = (module: Record<string, unknown>, name: string) =>
  Object.values(module).find(
    (value) =>
      typeof value === "function" && (value as { aggregateName?: unknown }).aggregateName === name,
  );

it.effect(
  "of every fixture model: a rule given to declare pins its proof, and a state named breaks the rule for real",
  () =>
    Effect.gen(function* () {
      const files = fs
        .readdirSync(fixtures)
        .filter((name) => name.endsWith(".model.ts"))
        .sort();
      /** Each proof that leaned on something, and how it stood once that was declared. */
      const pinned: Array<string> = [];
      const unpinned: Array<string> = [];
      /** Each state and command a report named that the real code was run on. */
      const replayed: Array<string> = [];
      const unbroken: Array<string> = [];
      /** The models the solver's names and a second proof say different things of. */
      const differs: Array<string> = [];
      let leant = 0;
      for (const file of files) {
        const source = new URL(file, fixtures);
        const module = (yield* Effect.promise(() => import(source.pathname))) as Record<
          string,
          unknown
        >;
        const models = Object.entries(module).filter(
          (entry) =>
            typeof entry[1] === "function" &&
            typeof (entry[1] as { modelName?: unknown }).modelName === "string" &&
            Array.isArray((entry[1] as { aggregates?: unknown }).aggregates),
        );
        for (const [name, model] of models) {
          const apis = Object.values(module).filter(
            (value) =>
              typeof value === "function" && (value as { model?: unknown }).model === model,
          );
          if (apis.length === 0) continue;
          const id = `${file.replace(".model.ts", "")}.${name}`;
          // Proofs are what is asked about here: the search is kept short.
          const options = { apis: apis as never, cache: false as const, depth: 1, limit: 2_000 };
          const report = yield* Native.check(model as never, { ...options, source }).pipe(
            Effect.catchTag("NativeError", () => Effect.succeed(undefined)),
          );
          if (report === undefined) continue;

          // Which rules a proof leans on is what the solver named with its answers. Proving
          // everything again with them left out says the same of every rule.
          const twice = yield* Native.check(model as never, {
            ...options,
            source,
            leans: "proved",
          });
          const leans = (from: Native.Report) =>
            from.rules.map((rule) => [
              rule.name,
              rule.standing,
              (rule.inferred ?? []).map((one) => [one.aggregate, one.name, one.rule, one.from]),
            ]);
          if (JSON.stringify(leans(report)) !== JSON.stringify(leans(twice))) differs.push(id);
          leant += report.rules.filter((rule) => (rule.inferred ?? []).length > 0).length;

          // What the report gives to declare is declared, all of it at once.
          const leaning = report.rules.filter(
            (rule) => rule.standing === "proved" && (rule.inferred ?? []).length > 0,
          );
          const given = leaning.flatMap((rule) => rule.inferred ?? []);
          if (given.length > 0 && given.every((one) => one.rule !== undefined)) {
            let text = fs.readFileSync(source, "utf8");
            const seen = new Set<string>();
            for (const [at, one] of given.entries()) {
              if (seen.has(`${one.aggregate} ${one.rule}`)) continue;
              seen.add(`${one.aggregate} ${one.rule}`);
              text = declare(one.aggregate, one.name ?? `Found${at}`, one.rule!)(text);
            }
            fs.mkdirSync(scratch, { recursive: true });
            // Beside the fixtures, so that what the file imports is where it says.
            const written = new URL(`${id}.pinned.ts`, fixtures);
            fs.writeFileSync(written, text);
            const again = yield* Native.check(model as never, {
              ...options,
              source: written,
              // What the solver found is declared: the rule is then proved without its search.
              passes: STEPS,
            }).pipe(Effect.ensuring(Effect.sync(() => fs.rmSync(written, { force: true }))));
            for (const rule of leaning) {
              const now = again.rules.find((one) => one.name === rule.name);
              (now?.standing === "proved" && now.inferred === undefined ? pinned : unpinned).push(
                `${id} ${rule.name}`,
              );
            }
          } else {
            unpinned.push(...leaning.map((rule) => `${id} ${rule.name}: no rule to declare`));
          }

          // A state and a command a report names break the rule in the real code.
          for (const rule of report.rules) {
            const why = rule.why;
            if (
              rule.kind !== "aggregate" ||
              why?.reason !== "not-inductive" ||
              why.state === undefined ||
              why.by === undefined
            )
              continue;
            const [of, own] = rule.name.split(".");
            const real = aggregateOf(module, of!);
            const definition = real === undefined ? undefined : definitionOf(real);
            const plain = (value: unknown) =>
              ["string", "boolean"].includes(typeof value) || Number.isSafeInteger(value);
            // A state that is one record of plain values, all of which the solver named,
            // and a handler written plainly: what the real code makes of it is asked.
            if (
              definition === undefined ||
              typeof definition.decide[why.by] !== "function" ||
              typeof definition.invariants?.[own!] !== "function" ||
              "_tag" in definition.initial ||
              Object.keys(definition.initial).some((key) => !(key in why.state!)) ||
              ![...Object.values(why.state), ...Object.values(why.input ?? {})].every(plain)
            )
              continue;
            const state = { ...why.state } as never;
            const ran = (() => {
              try {
                if (!definition.invariants[own!]!(state)) return "the rule is false of the state";
                const events = definition.decide[why.by!]!(state, {
                  _tag: why.by,
                  ...why.input,
                } as never);
                if (!Array.isArray(events)) return undefined;
                if (why.way !== `records ${events.map((event) => event._tag).join(", ")}`)
                  return `it ${why.way}, and the real code records ${events.map((event) => event._tag).join(", ")}`;
                let after = state as object;
                for (const event of events)
                  after = definition.evolve[event._tag]!(after as never, event as never);
                return definition.invariants[own!]!(after as never)
                  ? "the real code keeps the rule"
                  : "broken";
              } catch {
                return undefined;
              }
            })();
            if (ran === "broken") replayed.push(`${id} ${rule.name}`);
            else if (ran !== undefined) unbroken.push(`${id} ${rule.name}: ${ran}`);
          }
        }
      }
      expect(differs, "what the solver named is not what proving again finds").toEqual([]);
      expect(leant).toBeGreaterThanOrEqual(8);
      expect(unpinned, "a rule given to declare does not pin the proof it was given for").toEqual(
        [],
      );
      expect(unbroken, "a state a report names does not break the rule in the real code").toEqual(
        [],
      );
      // Enough of each were had to say so of.
      expect(pinned.length).toBeGreaterThanOrEqual(8);
      expect(replayed.length).toBeGreaterThanOrEqual(5);
    }).pipe(Effect.provide(NodeServices.layer)),
  900_000,
);

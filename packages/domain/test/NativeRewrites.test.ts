import * as fs from "node:fs";
import * as Native from "@alchemy.run/domain/Native";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import { random } from "../bench/corpus/lists.ts";

// What a proof says of an instance whose history was rewritten is so of every history, and of
// one that was rewritten again and recorded on since.

const scratch = new URL("./fixtures/.lists/", import.meta.url);

const check = (file: URL, model: string) =>
  Effect.gen(function* () {
    const module = (yield* Effect.promise(() => import(file.pathname))) as Record<string, never>;
    const report = yield* Native.check(module[model]!, {
      source: file,
      apis: [module[`${model}Api`]!],
      cache: false,
      limit: 20_000,
    });
    expect(report.refuted ?? []).toEqual([]);
    // A rewrite that makes an event its schema refuses throws, and is said to.
    const thrown = ") throws: ";
    expect((report.unread ?? []).filter((one) => !JSON.stringify(one).includes(thrown))).toEqual(
      [],
    );
    return Object.fromEntries(report.rules.map((rule) => [rule.name, rule.standing]));
  });

const rewritten = new URL("./fixtures/Rewritten.model.ts", import.meta.url);

it.effect(
  "a rule a rewrite keeps is proved, and one it breaks is broken",
  () =>
    Effect.gen(function* () {
      // Between the two events of one command more is owed than the limit: that rule is not
      // one that holds after every event, and is proved all the same.
      expect(yield* check(rewritten, "Lowered")).toEqual({
        "Tab.WithinTheLimit": "proved",
        "Tab.OwesNoLessThanNothing": "broken",
        "Tab.ChargesAreCounted": "proved",
      });
      expect(yield* check(rewritten, "Unpaid")).toEqual({
        "Tab.WithinTheLimit": "broken",
        "Tab.OwesNoLessThanNothing": "proved",
        "Tab.ChargesAreCounted": "proved",
      });
      expect(yield* check(rewritten, "Metered")).toEqual({
        "Meter.CountsUp": "proved",
        "Meter.LateIsCounted": "proved",
      });
    }).pipe(Effect.provide(NodeServices.layer)),
  120_000,
);

it.effect(
  "an event its schema refuses is never recorded: making it throws, and the report says so",
  () =>
    Effect.gen(function* () {
      fs.mkdirSync(scratch, { recursive: true });
      const file = new URL("Overfull.model.ts", scratch);
      fs.writeFileSync(
        file,
        `
import * as Domain from "@alchemy.run/domain";
import * as Schema from "effect/Schema";
const Few = Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 4 }));
export class Took extends Domain.Event("Took", { n: Few }) {}
export class Take extends Domain.Command("Take", {
  input: { id: Schema.String, n: Few }, events: [Took],
}) {}
export class Box extends Domain.Aggregate("Box", {
  id: Schema.String,
  state: Schema.Struct({ most: Schema.Int }),
  initial: { most: 0 },
  commands: [Take],
  keyOf: (cmd) => cmd.id,
  decide: { Take: (_, { n }) => [new Took({ n: n + 1 })] },
  evolve: { Took: (box, { n }) => ({ most: Math.max(box.most, n) }) },
  invariants: { AtMostFour: (box) => box.most <= 4 },
}) {}
export class Boxes extends Domain.Model("Boxes", { aggregates: [Box] }) {}
export class BoxesApi extends Domain.Api("BoxesApi", {
  model: Boxes, commands: ["Take"], views: [], streams: [], queries: [],
}) {}
`,
      );
      const module = (yield* Effect.promise(() => import(file.pathname))) as Record<string, any>;
      expect(() => new module.Took({ n: 5 })).toThrow();
      const report = yield* Native.check(module.Boxes, {
        source: file,
        apis: [module.BoxesApi],
        cache: false,
      });
      expect(report.rules.map((rule) => rule.standing)).toEqual(["checked"]);
      expect((report.unread ?? []).join("\n")).toContain(
        "Overfull.model.ts:15: new Took({ n: 5 }) throws: `n` is 5, and its schema allows only a whole number from 1 to 4",
      );
      expect(report.notRun?.[0]?.instead).toBe(
        "refuse the input before it is made, or have its schema allow it",
      );
    }).pipe(Effect.provide(NodeServices.layer)),
  60_000,
);

interface State {
  a: number;
  b: number;
  c: boolean;
}
type Event = { readonly _tag: "Up" | "Down"; readonly n: number };

/** A model written at random: each part of it as it is written, for the model and for here. */
const written = (seed: number) => {
  const dice = random(seed);
  const pick = <A>(from: ReadonlyArray<A>): A => from[Math.floor(dice() * from.length)]!;
  const some = <A>(from: ReadonlyArray<A>, count: number): Array<A> =>
    [...from]
      .map((one) => [dice(), one] as const)
      .sort(([x], [y]) => x - y)
      .slice(0, count)
      .map(([, one]) => one);
  return {
    evolve: {
      Up: pick([
        "{ a: s.a + n, b: s.b + 1, c: s.c }",
        "{ a: s.a + n, b: s.b + n, c: s.c }",
        "{ a: s.a + n, b: s.a, c: s.c || n > 2 }",
        "{ a: s.a + n, b: s.b, c: true }",
      ]),
      Down: pick([
        "{ a: s.a - n, b: s.b, c: s.c }",
        "{ a: s.a - n, b: s.b - 1, c: s.c }",
        "{ a: s.a, b: s.b - n, c: false }",
        "{ a: Math.max(0, s.a - n), b: s.b, c: s.c }",
      ]),
    },
    decide: {
      Go: pick([
        "[new Up({ n })]",
        "[new Up({ n }), new Down({ n })]",
        "[new Up({ n }), new Up({ n })]",
        "s.a + n <= 5 ? [new Up({ n })] : []",
      ]),
      Back: pick([
        "s.a >= n ? [new Down({ n })] : []",
        "s.a >= n && s.b > 0 ? [new Down({ n }), new Up({ n: 1 })] : []",
        "s.c ? [new Down({ n })] : []",
        "s.b >= n ? [new Down({ n })] : []",
      ]),
    },
    rewrites: some(
      [
        "Up: ({ n }) => new Up({ n: n + 1 })",
        "Up: () => new Up({ n: 1 })",
        "Up: () => null",
        "Up: (e) => (e.n > 2 ? null : e)",
        "Down: () => null",
        "Down: ({ n }) => new Down({ n: n - 1 })",
        "Down: ({ n }) => new Up({ n })",
        "Up: ({ n }) => new Down({ n }), Down: ({ n }) => new Up({ n })",
      ],
      1 + Math.floor(dice() * 2),
    ),
    rules: [
      "s.a >= 0",
      "s.b >= 0",
      "s.a <= 5",
      "s.a >= s.b",
      "s.a <= s.b",
      "!s.c || s.a > 0",
      "s.c || s.a <= 9",
      "s.a + s.b >= 0",
    ],
  };
};

/** The rules some history breaks: commands and rewrites run at random, a number of times. */
const broken = (model: ReturnType<typeof written>, seed: number) => {
  const dice = random(seed);
  const made = (tag: Event["_tag"]) =>
    function (this: unknown, { n }: { n: number }) {
      // What the event's schema says: a rewrite that makes another is refused.
      if (n < 1 || n > 4) throw new RangeError();
      return { _tag: tag, n };
    };
  const run = <A>(code: string) =>
    new Function("Up", "Down", `return ${code}`)(made("Up"), made("Down")) as A;
  type Evolve = (s: State, e: Event) => State;
  const evolve = {
    Up: run<Evolve>(`(s, { n }) => (${model.evolve.Up})`),
    Down: run<Evolve>(`(s, { n }) => (${model.evolve.Down})`),
  };
  const decide = Object.values(model.decide).map((code) =>
    run<(s: State, c: { n: number }) => Array<Event>>(`(s, { n }) => (${code})`),
  );
  const rewrites = model.rewrites.map((code) =>
    run<Partial<Record<Event["_tag"], (event: Event) => Event | null>>>(`({ ${code} })`),
  );
  const rules = model.rules.map((code) => run<(s: State) => boolean>(`(s) => (${code})`));
  const out = new Set<number>();
  for (let history = 0; history < 1_500; history++) {
    let events: Array<Event> = [];
    for (let step = 0; step < 7; step++) {
      const state = events.reduce((s, e) => evolve[e._tag](s, e), { a: 0, b: 0, c: false });
      if (dice() < 0.7) {
        const decided = decide[Math.floor(dice() * decide.length)]!;
        events = [...events, ...decided(state, { n: 1 + Math.floor(dice() * 4) })];
      } else {
        const by = rewrites[Math.floor(dice() * rewrites.length)]!;
        try {
          events = events.flatMap(
            (event) => by[event._tag]?.(event) ?? (by[event._tag] ? [] : event),
          );
        } catch {
          continue;
        }
      }
      const after = events.reduce((s, e) => evolve[e._tag](s, e), { a: 0, b: 0, c: false });
      rules.forEach((rule, at) => rule(after) || out.add(at));
    }
  }
  return out;
};

const source = (model: ReturnType<typeof written>) => `
import * as Domain from "@alchemy.run/domain";
import * as Schema from "effect/Schema";
const Few = Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 4 }));
export class Up extends Domain.Event("Up", { n: Few }) {}
export class Down extends Domain.Event("Down", { n: Few }) {}
export class Go extends Domain.Command("Go", {
  input: { id: Schema.String, n: Few }, events: [Up, Down],
}) {}
export class Back extends Domain.Command("Back", {
  input: { id: Schema.String, n: Few }, events: [Up, Down],
}) {}
export class Thing extends Domain.Aggregate("Thing", {
  id: Schema.String,
  state: Schema.Struct({ a: Schema.Int, b: Schema.Int, c: Schema.Boolean }),
  initial: { a: 0, b: 0, c: false },
  commands: [Go, Back],
  keyOf: (cmd) => cmd.id,
  decide: {
    Go: (s, { n }) => ${model.decide.Go},
    Back: (s, { n }) => ${model.decide.Back},
  },
  evolve: {
    Up: (s, { n }) => (${model.evolve.Up}),
    Down: (s, { n }) => (${model.evolve.Down}),
  },
  invariants: {
    ${model.rules.map((rule, at) => `Rule${at}: (s) => ${rule},`).join("\n    ")}
  },
}) {}
${model.rewrites
  .map(
    (events, at) =>
      `export class Rewrite${at} extends Domain.Rewrite("Rewrite${at}", { of: Thing, events: { ${events} } }) {}`,
  )
  .join("\n")}
export class Things extends Domain.Model("Things", {
  aggregates: [Thing],
  rewrites: [${model.rewrites.map((_, at) => `Rewrite${at}`).join(", ")}],
}) {}
export class ThingsApi extends Domain.Api("ThingsApi", {
  model: Things, commands: ["Go", "Back"], views: [], streams: [], queries: [],
}) {}
`;

const SEEDS = Number(process.env.REWRITES ?? 40);

it.effect(
  "no rule that is proved is broken by any history, however it was rewritten",
  () =>
    Effect.gen(function* () {
      fs.mkdirSync(scratch, { recursive: true });
      const wrong: Array<unknown> = [];
      let proved = 0;
      let missed = 0;
      for (let seed = 1; seed <= SEEDS; seed++) {
        const model = written(seed);
        const file = new URL(`Things${seed}.model.ts`, scratch);
        fs.writeFileSync(file, source(model));
        const stands = yield* check(file, "Things");
        const breaks = broken(model, seed);
        model.rules.forEach((rule, at) => {
          const standing = stands[`Thing.Rule${at}`];
          if (standing === "proved") proved++;
          else if (!breaks.has(at)) missed++;
          if (standing === "proved" && breaks.has(at)) wrong.push([seed, rule, model]);
        });
      }
      if (process.env.REWRITES)
        fs.writeFileSync("/tmp/rewrites.txt", `proved ${proved}, held and not proved ${missed}`);
      expect(wrong).toEqual([]);
      expect(proved).toBeGreaterThan(SEEDS / 2);
    }).pipe(Effect.provide(NodeServices.layer)),
  600_000,
);

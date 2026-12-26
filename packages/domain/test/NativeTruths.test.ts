import * as fs from "node:fs";
import { fileURLToPath } from "node:url";
import * as Native from "@alchemy.run/domain/Native";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";

// Rules written at random of a state small enough to know everything about. A box holds two
// whole numbers from -3 to 3, a truth and one of two words; one command sets them, behind a
// guard written at random, to values worked out at random of what it is given. JavaScript
// reaches every state the box can be in, by running the model's own `decide` and `evolve` on
// every state and every command, and calls every rule on each: whether a rule is true is
// known, exactly. The engine is held to that. A rule it proves is true, a rule it breaks is
// false, and one it checks through every model is true. What a proof makes of an expression
// is what JavaScript makes of it, or one of these says so.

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

const dir = new URL("./fixtures/.truths/", import.meta.url);
const written = new URL("./fixtures/truths.json", import.meta.url);

/** How many models, and how many rules of each: each rule is written beside its opposite. */
const MODELS = Number(process.env.TRUTHS ?? 24);
const RULES = 30;

const seeded = (seed: number) => () => {
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};

/** Expressions written at random over what is in hand: `names` are its whole numbers. */
const writer = (next: () => number) => {
  const pick = <T>(from: ReadonlyArray<T>): T => from[Math.floor(next() * from.length)]!;
  const small = () => pick(["0", "1", "2", "3", "(-1)", "(-2)", "4", "6"]);
  const number = (depth: number, of: Hand): string => {
    const leaf = () => pick([...of.numbers, ...of.numbers, small()]);
    if (depth <= 0) return leaf();
    const sub = () => number(depth - 1, of);
    return pick([
      leaf,
      leaf,
      () => `(${sub()} ${pick(["+", "-", "+", "-", "*"])} ${sub()})`,
      () => `(-${sub()})`,
      () => `Math.${pick(["max", "min"])}(${sub()}, ${sub()})`,
      () => `Math.abs(${sub()})`,
      () => `(${sub()} % ${pick(["2", "3", "5"])})`,
      () => `(${truth(depth - 1, of)} ? ${sub()} : ${sub()})`,
      () =>
        `[${sub()}, ${sub()}, ${small()}].filter((item) => item ${pick(["<", ">", "!=="])} ${sub()}).length`,
      () => `[${sub()}, ${sub()}].reduce((sum, item) => sum + item, ${small()})`,
      () =>
        `[${sub()}, ${sub()}].map((item) => item ${pick(["+", "-", "*"])} ${small()})[${pick(["0", "1"])}]!`,
    ])();
  };
  const text = (depth: number, of: Hand): string => {
    const leaf = () => pick([...of.texts, '"a"', '"b"', '"ab"']);
    if (depth <= 0) return leaf();
    return pick([
      leaf,
      () => `\`\${${text(depth - 1, of)}}-\${${number(depth - 1, of)}}\``,
      () => `\`\${${text(depth - 1, of)}}\${${text(depth - 1, of)}}\``,
      () => `(${truth(depth - 1, of)} ? ${text(depth - 1, of)} : ${text(depth - 1, of)})`,
    ])();
  };
  const truth = (depth: number, of: Hand): string => {
    const leaf = () => pick([...of.truths, ...of.truths, "true", "false"]);
    if (depth <= 0) return leaf();
    const sub = () => truth(depth - 1, of);
    const some = () => number(depth - 1, of);
    return pick([
      () => `(${some()} ${pick(["<", "<=", ">", ">=", "===", "!=="])} ${some()})`,
      () => `(${some()} ${pick(["<", "<=", ">", ">="])} ${small()})`,
      () => `(${sub()} ${pick(["&&", "||"])} ${sub()})`,
      () => `!${sub()}`,
      () => `(${text(depth - 1, of)} ${pick(["===", "!=="])} ${text(depth - 1, of)})`,
      () =>
        `${text(depth - 1, of)}.${pick(["startsWith", "endsWith", "includes"])}(${pick(['"a"', '"b"', '"-"', '"a-"'])})`,
      () =>
        `[${some()}, ${some()}, ${small()}].${pick(["some", "every"])}((item) => item ${pick(["<", ">=", "!=="])} ${some()})`,
      () => `[${small()}, ${small()}, ${small()}].includes(${some()})`,
      () => `(${sub()} ? ${sub()} : ${sub()})`,
    ])();
  };
  return { pick, number, text, truth };
};

interface Hand {
  readonly numbers: ReadonlyArray<string>;
  readonly truths: ReadonlyArray<string>;
  readonly texts: ReadonlyArray<string>;
}

const STATE: Hand = { numbers: ["s.x", "s.y"], truths: ["s.flag"], texts: ["s.name"] };
const BOTH: Hand = {
  numbers: ["s.x", "s.y", "c.x", "c.y"],
  truths: ["s.flag", "c.flag"],
  texts: ["s.name", "c.name"],
};

/** A model of one box, and how many rules it has. */
const modelOf = (name: string, seed: number) => {
  const { pick, number, truth } = writer(seeded(seed));
  // A number is kept in the box whatever it is worked out to be.
  const kept = (value: string) => `Math.max(-3, Math.min(3, ${value}))`;
  const field = (own: string) =>
    pick([() => `c.${own}`, () => `c.${own}`, () => kept(number(2, BOTH)), () => `s.${own}`])();
  const rules: Array<string> = [];
  for (let at = 0; at < RULES / 2; at++) {
    const rule = truth(pick([1, 2, 2, 3]), STATE);
    rules.push(rule, `!(${rule})`);
  }
  return `// @ts-nocheck
import * as Domain from "@alchemy.run/domain";
import * as Schema from "effect/Schema";

const Whole = Schema.Int.check(Schema.isBetween({ minimum: -3, maximum: 3 }));
const Word = Schema.Literals(["a", "b"]);
const fields = { x: Whole, y: Whole, flag: Schema.Boolean, name: Word };

export class WasSet extends Domain.Event("WasSet", fields) {}
export class Refused extends Domain.Rejection("Refused", {}) {}
export class Set extends Domain.Command("Set", {
  input: { id: Schema.String, ...fields },
  events: [WasSet],
  rejects: [Refused],
}) {}

export class Box extends Domain.Aggregate("Box", {
  id: Schema.String,
  state: Schema.Struct(fields),
  initial: { x: ${pick(["0", "1", "-2"])}, y: ${pick(["0", "3", "-1"])}, flag: ${pick(["true", "false"])}, name: "${pick(["a", "b"])}" },
  invariants: {
${rules.map((rule, at) => `    r${at}: (s) => ${rule},`).join("\n")}
  },
  commands: [Set],
  keyOf: (cmd) => cmd.id,
  decide: {
    Set: (s, c) =>
      ${pick([() => "true", () => truth(2, BOTH), () => truth(3, BOTH)])()}
        ? [new WasSet({ x: ${field("x")}, y: ${field("y")}, flag: ${pick(["c.flag", "c.flag", "s.flag", `(${truth(2, BOTH)})`])}, name: ${pick(["c.name", "c.name", "s.name"])} })]
        : new Refused(),
  },
  evolve: {
    WasSet: (s, e) => ({ x: ${pick(["e.x", "e.x", "e.y"])}, y: ${pick(["e.y", "e.y", "s.x"])}, flag: e.flag, name: e.name }),
  },
}) {}

export class ${name} extends Domain.Model("${name}", { aggregates: [Box] }) {}
export class ${name}Api extends Domain.Api("${name}Api", {
  model: ${name},
  commands: ["Set"],
  views: [],
  streams: [],
  queries: [],
}) {}
`;
};

interface State {
  readonly x: number;
  readonly y: number;
  readonly flag: boolean;
  readonly name: string;
}

/** Whether each rule holds of every state the box can be in, by running the model itself. */
const truths = (module: Record<string, unknown>): ReadonlyArray<boolean> => {
  const { initial, invariants, decide, evolve } = (
    module.Box as {
      readonly definition: {
        readonly initial: State;
        readonly invariants: Record<string, (state: State) => boolean>;
        readonly decide: { readonly Set: (state: State, command: unknown) => unknown };
        readonly evolve: { readonly WasSet: (state: State, event: unknown) => State };
      };
    }
  ).definition;
  const Set = module.Set as new (input: unknown) => unknown;
  const numbers = [-3, -2, -1, 0, 1, 2, 3];
  const commands = numbers.flatMap((x) =>
    numbers.flatMap((y) =>
      [true, false].flatMap((flag) =>
        ["a", "b"].map((name) => new Set({ id: "box", x, y, flag, name })),
      ),
    ),
  );
  const keyOf = (state: State) => `${state.x}|${state.y}|${state.flag}|${state.name}`;
  const reached = new Map<string, State>();
  const left: Array<State> = [];
  for (const command of commands) {
    // A box is one once it has recorded: where it starts is no state a rule is said of.
    const made = decide.Set(initial, command);
    if (!Array.isArray(made)) continue;
    const after = made.reduce((state: State, event) => evolve.WasSet(state, event), initial);
    if (!reached.has(keyOf(after))) {
      reached.set(keyOf(after), after);
      left.push(after);
    }
  }
  while (left.length > 0) {
    const state = left.pop()!;
    for (const command of commands) {
      const made = decide.Set(state, command);
      if (!Array.isArray(made)) continue;
      const after = made.reduce((held: State, event) => evolve.WasSet(held, event), state);
      if (!reached.has(keyOf(after))) {
        reached.set(keyOf(after), after);
        left.push(after);
      }
    }
  }
  return Object.keys(invariants).map((name) =>
    [...reached.values()].every((state) => invariants[name]!(state) === true),
  );
};

it.effect(
  "what the engine says of a rule written at random is what running every state says",
  () =>
    Effect.gen(function* () {
      fs.mkdirSync(dir, { recursive: true });
      const judged = yield* Effect.forEach(
        Array.from({ length: MODELS }, (_, at) => at + 1),
        (seed) =>
          Effect.gen(function* () {
            const name = `Truths${seed}`;
            const source = new URL(`${name}.model.ts`, dir);
            fs.writeFileSync(source, modelOf(name, seed * 7919));
            const module = (yield* Effect.promise(() => import(fileURLToPath(source)))) as Record<
              string,
              unknown
            >;
            const known = truths(module);
            const report = yield* Native.check(module[name] as never, {
              source,
              apis: [module[`${name}Api`]] as never,
              // Every value a field can take is sent: a search that ends has been everywhere.
              scope: { numbers: [-3, -2, -1, 0, 1, 2, 3] },
              limit: 50_000,
            });
            const wrong: Array<string> = [...(report.refuted ?? [])];
            // What is written down is what is proved step by step, which is the same
            // whatever solver answers. What a solver finds for a rule to rest on is held
            // to the truth above like the rest, and not written down: one version of a
            // solver finds what another gives up on.
            const steady = yield* Native.check(module[name] as never, {
              source,
              apis: [module[`${name}Api`]] as never,
              scope: { numbers: [-3, -2, -1, 0, 1, 2, 3] },
              limit: 1,
              passes: STEPS,
            });
            wrong.push(...(steady.refuted ?? []));
            let stood = "";
            let ways = 0;
            report.rules.forEach((rule, at) => {
              const so = known[at]!;
              const says =
                rule.standing === "proved" || (rule.standing === "checked" && report.complete);
              if (says && !so)
                wrong.push(`${name} ${rule.name} is ${rule.standing}, and a state breaks it`);
              if (rule.standing === "broken" && so)
                wrong.push(`${name} ${rule.name} is broken, and no state breaks it`);
              // A true rule that is not proved, `t`, is one a proof does not reach: it says why.
              if (rule.standing === "checked" && rule.unproved === undefined)
                wrong.push(`${name} ${rule.name} is not proved, and does not say why`);
              if (rule.unproved?.includes("ways through it")) ways++;
              const stepped = steady.rules[at]!.standing === "proved";
              if (stepped && !so)
                wrong.push(`${name} ${rule.name} is proved step by step, and a state breaks it`);
              // What the steps prove, every way of proving together proves too.
              if (stepped && rule.standing !== "proved")
                wrong.push(`${name} ${rule.name} is proved step by step, and not by every way`);
              stood += stepped ? "p" : so ? "t" : "b";
            });
            if ((report.unread ?? []).length > 0)
              wrong.push(`${name} has what the engine did not run: ${report.unread![0]}`);
            return [name, stood, wrong, report.complete, ways] as const;
          }),
        { concurrency: 4 },
      );
      expect(
        judged.flatMap(([, , wrong]) => wrong),
        "the engine says one thing of a rule, and every state it can be in another",
      ).toEqual([]);
      expect(judged.filter(([, , , complete]) => !complete).map(([name]) => name)).toEqual([]);
      const stands = Object.fromEntries(judged.map(([name, stood]) => [name, stood]));
      if (process.env.TRUTHS === undefined) {
        if (process.env.UPDATE_STANDINGS === "1")
          fs.writeFileSync(written, `${JSON.stringify(stands, null, 2)}\n`);
        expect(stands, "set UPDATE_STANDINGS=1 to write down how the rules now stand").toEqual(
          JSON.parse(fs.readFileSync(written, "utf8")),
        );
      }
      // Some have more ways through them than a proof follows, and say so.
      expect(judged.reduce((sum, [, , , , ways]) => sum + ways, 0)).toBeGreaterThan(0);
      const all = Object.values(stands).join("");
      // Enough are proved for a proof to have been held to something, and enough are false.
      expect(all.split("p").length - 1).toBeGreaterThan(MODELS * 3);
      expect(all.split("b").length - 1).toBeGreaterThan(MODELS * 3);
    }).pipe(Effect.provide(NodeServices.layer)),
  900_000,
);

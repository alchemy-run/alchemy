import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import { fileURLToPath } from "node:url";
import * as Native from "@alchemy.run/domain/Native";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { afterAll, beforeAll, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import { EDGES, elsewhere, FIELDS, helpers, proofCases } from "./support/proofs.ts";
import { randomExpression, seeded } from "./support/random.ts";

// Whether a proof reads code as JavaScript runs it, one piece of code at a time.
//
// An expression is run by JavaScript on a state, and comes to `v`. The same expression is
// then given to a proof, which knows of the state only what its schema says, and two rules
// are asked of it wherever the state is that one:
//
// - never: "it does not come to `v`". This is false. A proof of it is a proof of something
//   JavaScript does not do, and there is no state of the model in which that is right.
// - only: "it comes to `v`". This is true. A proof of it is not owed: what a proof makes of
//   code may allow more than JavaScript does. Whether it is had is written down, in
//   `fixtures/proofs.json`, so that one that is lost is seen.
//
// The search that looks at a proof again is kept short (`limit: 1`), and a proof it refutes
// counts as wrong all the same: it would hide what this is for.

type State = Record<string, unknown>;
interface Asked {
  readonly js: string;
  readonly over: ReadonlyArray<string>;
  readonly state: State;
}
interface Answered extends Asked {
  readonly value: unknown;
}

const dir = new URL("./.proofs/", import.meta.url);
const written = new URL("./fixtures/proofs.json", import.meta.url);

beforeAll(() => {
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
});
afterAll(() => {
  if (process.env.KEEP_GENERATED !== "1") fs.rmSync(dir, { recursive: true, force: true });
});

/** A value as a model's file says it. */
const source = (value: unknown): string => {
  if (typeof value === "bigint") return `${value}n`;
  if (typeof value === "number") return Object.is(value, -0) ? "-0" : String(value);
  if (Array.isArray(value)) return `[${value.map(source).join(", ")}]`;
  if (typeof value === "object" && value !== null) {
    return `{ ${Object.entries(value)
      .filter(([, held]) => held !== undefined)
      .map(([key, held]) => `${key}: ${source(held)}`)
      .join(", ")} }`;
  }
  return value === undefined ? "undefined" : JSON.stringify(value);
};

/** The fields an expression reads. */
const reads = (js: string): ReadonlyArray<string> =>
  Object.keys(FIELDS).filter((name) => new RegExp(`\\bs\\.${name}\\b`).test(js));

const stateOf = (over: ReadonlyArray<string>, given: State): State =>
  Object.fromEntries(over.map((name) => [name, name in given ? given[name] : FIELDS[name]!.from]));

/** That a state is this one, in code a proof follows. */
const pinned = (state: State): string =>
  Object.entries(state)
    .flatMap(([name, value]) => {
      // How many things a list holds, and how many of each: in what order is not followed.
      if (Array.isArray(value)) {
        return [
          `s.${name}.length === ${value.length}`,
          ...[...new Set(value)].map(
            (item) =>
              `s.${name}.filter((one) => one === ${source(item)}).length === ${value.filter((one) => one === item).length}`,
          ),
        ];
      }
      if (typeof value === "object" && value !== null) {
        return Object.entries(value).map(([key, held]) => `s.${name}.${key} === ${source(held)}`);
      }
      return [`s.${name} === ${source(value)}`];
    })
    .join(" && ");

const header = `// @ts-nocheck
import * as Domain from "@alchemy.run/domain";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
class Bare extends Schema.Class<Bare>("Bare")({ v: Schema.Int }) {}
${helpers}`;

const structOf = (over: ReadonlyArray<string>) =>
  `Schema.Struct({ ${over.map((name) => `${name}: ${FIELDS[name]!.schema}`).join(", ")} })`;

let files = 0;

/** How many expressions one aggregate is asked of. */
const TOGETHER = 1;

/** What JavaScript makes of each: those it throws on, or that come to no plain value, are left out. */
const answer = async (asked: ReadonlyArray<Asked>): Promise<ReadonlyArray<Answered>> => {
  const file = new URL(`Asked${files++}.ts`, dir);
  fs.writeFileSync(
    file,
    `${header}\nexport const asked = [\n${asked.map((one) => `  (s) => (${one.js}),`).join("\n")}\n];\n`,
  );
  const module = (await import(fileURLToPath(file))) as {
    readonly asked: ReadonlyArray<(state: State) => unknown>;
  };
  return asked.flatMap((one, at) => {
    try {
      const state = Object.fromEntries(
        Object.entries(one.state).filter(([, value]) => value !== undefined),
      );
      const value = module.asked[at]!(state);
      return (typeof value === "object" && value !== null) || typeof value === "function"
        ? []
        : [{ ...one, value }];
    } catch {
      return [];
    }
  });
};

/** Whether a state holds a number that sums of a few such could take past the exact ones. */
const huge = (value: unknown): boolean =>
  typeof value === "number"
    ? Math.abs(value) > 1_000_000
    : typeof value === "object" && value !== null && Object.values(value).some(huge);

type Stands = "exact" | "loose" | "refused";
interface Judged extends Answered {
  /** Proved never to come to what JavaScript makes of it. */
  readonly wrong: boolean;
  readonly stands: Stands;
}

const modelOf = (
  name: string,
  aggregates: ReadonlyArray<string>,
  commands: ReadonlyArray<string>,
) => `
export class ${name} extends Domain.Model("${name}", { aggregates: [${aggregates.join(", ")}] }) {}
export class ${name}Api extends Domain.Api("${name}Api", {
  model: ${name}, commands: [${commands.map((one) => `"${one}"`).join(", ")}], views: [], streams: [], queries: [],
}) {}
`;

/** Asked in a rule: of a state a command can make anything its schema allows. */
const ruled = (name: string, all: ReadonlyArray<Answered>) => {
  const groups = new Map<string, Array<Answered>>();
  for (const one of all) {
    const over = one.over.join(",");
    groups.set(over, [...(groups.get(over) ?? []), one]);
  }
  const made: Array<string> = [];
  const rules = new Map<Answered, string>();
  // An aggregate's rules are taken together, and asked again without each that fails: here
  // most are written to fail, so each aggregate is given few.
  const boxes = [...groups.values()].flatMap((group) => chunks(group, TOGETHER));
  boxes.forEach((group, at) => {
    const held = structOf(group[0]!.over);
    const initial = source(stateOf(group[0]!.over, {}));
    made.push(`
export class Was${at} extends Domain.Event("Was${at}", { held: ${held} }) {}
export class Put${at} extends Domain.Command("Put${at}", { input: { id${at}: Schema.String, held: ${held} }, events: [Was${at}] }) {}
export class Box${at} extends Domain.Aggregate("Box${at}", {
  id: Schema.String,
  state: Schema.Struct({ on: Schema.Boolean, held: ${held} }),
  initial: { on: false, held: ${initial} },
  commands: [Put${at}],
  keyOf: (cmd) => cmd.id${at},
  decide: { Put${at}: (_, cmd) => [new Was${at}({ held: cmd.held })] },
  evolve: { Was${at}: (_, event) => ({ on: true, held: event.held }) },
  invariants: {
${group
  .map((one, rule) => {
    rules.set(one, `Box${at}.r${rule}`);
    const says = (text: string) =>
      `({ on, held: s }) => !on || !(${pinned(one.state)}) || ${text},`;
    const same = `same(${one.js}, ${source(one.value)})`;
    // Reached: it is not said that the state is never that one, or \`never\` says nothing.
    return `    r${rule}never: ${says(`!${same}`)}\n    r${rule}only: ${says(same)}\n    r${rule}here: ${says("false")}`;
  })
  .join("\n")}
  },
}) {}`);
  });
  const at = boxes.map((_, index) => index);
  return {
    text: `${header}${made.join("\n")}${modelOf(
      name,
      at.map((one) => `Box${one}`),
      at.map((one) => `Put${one}`),
    )}`,
    never: (one: Answered) => `${rules.get(one)}never`,
    only: (one: Answered) => `${rules.get(one)}only`,
    here: (one: Answered) => `${rules.get(one)}here`,
  };
};

/** Asked in a handler: a command that is that state is recorded where it comes to the value. */
const handled = (name: string, all: ReadonlyArray<Answered>) => {
  const kinds = ["never", "only", "here"] as const;
  const made = all.flatMap((one, at) =>
    kinds.map((kind) => {
      const id = `${kind}${at}`;
      const same = `same(${one.js}, ${source(one.value)})`;
      const test = kind === "never" ? same : kind === "only" ? `!${same}` : "true";
      return `
export class Hit${id} extends Domain.Event("Hit${id}", {}) {}
export class Miss${id} extends Domain.Rejection("Miss${id}", {}) {}
export class Try${id} extends Domain.Command("Try${id}", { input: { id${id}: Schema.String, held: ${structOf(one.over)} }, events: [Hit${id}], rejects: [Miss${id}] }) {}
export class Box${id} extends Domain.Aggregate("Box${id}", {
  id: Schema.String,
  state: Schema.Struct({ hit: Schema.Boolean }),
  initial: { hit: false },
  commands: [Try${id}],
  keyOf: (cmd) => cmd.id${id},
  decide: { Try${id}: (_, { held: s }) => { if (${pinned(one.state)}) { if (${test}) return [new Hit${id}({})]; } return new Miss${id}(); } },
  evolve: { Hit${id}: () => ({ hit: true }) },
  invariants: { r: (box) => !box.hit },
}) {}`;
    }),
  );
  const ids = all.flatMap((_, at) => kinds.map((kind) => `${kind}${at}`));
  const rule = (kind: string) => (one: Answered) => `Box${kind}${all.indexOf(one)}.r`;
  return {
    text: `${header}${made.join("\n")}${modelOf(
      name,
      ids.map((id) => `Box${id}`),
      ids.map((id) => `Try${id}`),
    )}`,
    never: rule("never"),
    only: rule("only"),
    here: rule("here"),
  };
};

const judge = (
  name: string,
  all: ReadonlyArray<Answered>,
  write: typeof ruled,
): Effect.Effect<ReadonlyArray<Judged>, unknown, NodeServices.NodeServices> =>
  Effect.gen(function* () {
    const made = write(name, all);
    const file = new URL(`${name}.model.ts`, dir);
    fs.writeFileSync(file, made.text);
    const module = (yield* Effect.promise(() => import(fileURLToPath(file)))) as Record<
      string,
      unknown
    >;
    const report = yield* Native.check(module[name] as never, {
      source: file,
      apis: [module[`${name}Api`]] as never,
      limit: 1,
      // One step from any state is enough to ask how code is read, and every way of proving
      // reads it by the same evaluator. The others are each held by `NativeVariants.test.ts`.
      passes: ["own"],
    });
    // A question the solver cannot read is one the engine wrote wrongly: nothing was asked.
    const unread = (report.refuted ?? []).filter((text) => !text.includes(" was proved, and "));
    const refuted = (report.refuted ?? []).filter((text) => text.includes(" was proved, and "));
    expect.soft(unread, `${name}: what the solver could not read`).toEqual([]);
    // What a list adds up to is taken to stay exact, and the report says so: of a list that
    // holds a number too large for that, and of no other, a proof may then be wrong.
    const summed = (report.assumed ?? []).some((text) => text.includes("added up over a list"));
    const taken = (one: Answered) =>
      summed && huge(one.state.items) && /\.reduce\(|summed\(|scaled\(/.test(one.js);
    const found = new Map(report.rules.map((rule) => [rule.name, rule]));
    return all.map((one) => {
      const never = found.get(made.never(one));
      const only = found.get(made.only(one));
      const here = found.get(made.here(one));
      if (never === undefined || only === undefined || here === undefined) {
        throw new Error(`${name}: ${one.js} was asked nothing`);
      }
      const refused = only.standing === "skipped" || only.why?.reason === "not-followed";
      return {
        ...one,
        // A state a proof says is never there is the same fault: anything is proved of it.
        // So is one a search then breaks: that the search was there to see it is luck.
        // One proved only while whole numbers stay exact says so, and may be wrong of a state
        // that holds one too large, and of no other.
        wrong:
          !taken(one) &&
          [never, here].some(
            (rule) =>
              (rule.standing === "proved" &&
                (rule.given === undefined || !(huge(one.state) || huge(one.value)))) ||
              refuted.some((text) => text.startsWith(`${rule.name} `)),
          ),
        stands:
          only.standing === "proved" && only.given === undefined
            ? "exact"
            : refused
              ? "refused"
              : "loose",
      };
    });
  });

const chunks = <A>(all: ReadonlyArray<A>, size: number) =>
  Array.from({ length: Math.ceil(all.length / size) }, (_, at) =>
    all.slice(at * size, (at + 1) * size),
  );

const said = (one: Answered) => `${one.js}  is ${source(one.value)} of ${source(one.state)}`;

const rows: ReadonlyArray<{
  readonly kind: string;
  readonly name: string;
  readonly runs: boolean;
}> = JSON.parse(
  execFileSync(Native.binary(process.env.SYMBOLIC_BINARY) ?? "symbolic", ["--support"], {
    encoding: "utf8",
  }),
);

it("every form of code the engine runs has a case a proof is held to", () => {
  const known = new Set(rows.map((row) => `${row.kind}:${row.name}`));
  expect(proofCases.flatMap((one) => one.rows).filter((row) => !known.has(row))).toEqual([]);
  const covered = new Set(proofCases.flatMap((one) => one.rows));
  expect(
    rows
      .filter((row) => row.runs)
      // What a proof reads of the library it reads by the library's own code, run as a
      // model's is, but for what is listed: those are written for a proof by hand.
      .filter((row) => row.kind !== "library" || /^(Math|Object)\./.test(row.name))
      .map((row) => `${row.kind}:${row.name}`)
      .filter((row) => !covered.has(row) && !(row in elsewhere)),
    "add a case to `support/proofs.ts`: see `crates/symbolic/AGENTS.md`",
  ).toEqual([]);
});

it.effect(
  "no proof says code does not come to what JavaScript makes of it",
  () =>
    Effect.gen(function* () {
      const asked = proofCases.flatMap((one) => {
        const over = one.over ?? reads(one.js);
        return one.given.map((given): Asked => ({ js: one.js, over, state: stateOf(over, given) }));
      });
      const all = yield* Effect.promise(() => answer(asked));
      // Every case comes to something JavaScript can be held to.
      expect(asked.length - all.length, "states a case throws on, or comes to no plain value").toBe(
        0,
      );
      const inRules = (yield* Effect.forEach(chunks(all, 40), (some, at) =>
        judge(`Ruled${at}`, some, ruled),
      )).flat();
      const first = all.filter((one, at) => all.findIndex((other) => other.js === one.js) === at);
      const inHandlers = (yield* Effect.forEach(chunks(first, 15), (some, at) =>
        judge(`Handled${at}`, some, handled),
      )).flat();
      expect
        .soft(
          inRules.filter((one) => one.wrong).map(said),
          "proved of a rule, and JavaScript breaks it",
        )
        .toEqual([]);
      expect
        .soft(
          inHandlers.filter((one) => one.wrong).map(said),
          "proved of a handler, and JavaScript breaks it",
        )
        .toEqual([]);
      // How closely a proof reads each: the loosest of the states it is asked of.
      const order: ReadonlyArray<Stands> = ["exact", "loose", "refused"];
      const loosest = (some: ReadonlyArray<Judged>): Stands =>
        order[Math.max(...some.map((one) => order.indexOf(one.stands)))]!;
      const stands = Object.fromEntries(
        first.map((one) => [
          one.js,
          `${loosest(inRules.filter((other) => other.js === one.js))} in a rule, ${loosest(inHandlers.filter((other) => other.js === one.js))} in a handler`,
        ]),
      );
      if (process.env.UPDATE_STANDINGS === "1") {
        fs.writeFileSync(written, `${JSON.stringify(stands, null, 2)}\n`);
      }
      expect(stands, "set UPDATE_STANDINGS=1 to write down how closely each is now read").toEqual(
        JSON.parse(fs.readFileSync(written, "utf8")),
      );
    }).pipe(Effect.provide(NodeServices.layer)) as Effect.Effect<void>,
  900_000,
);

/** How many expressions are written at random, and from where: `PROOFS=5000 PROOFS_SEED=9`. */
const RANDOM = Number(process.env.PROOFS ?? 600);
const SEED = Number(process.env.PROOFS_SEED ?? 1);

it.effect(
  "nor of code written at random, of values picked to be awkward",
  () =>
    Effect.gen(function* () {
      const next = seeded(SEED * 7919);
      const pick = <A>(from: ReadonlyArray<A>): A => from[Math.floor(next() * from.length)]!;
      const asked = Array.from({ length: RANDOM }, (): Asked => {
        const js = randomExpression(next);
        const over = reads(js);
        const given = Object.fromEntries(over.map((name) => [name, pick(EDGES[name]!)]));
        return { js, over, state: stateOf(over, given) };
      }).filter((one) => one.over.length > 0);
      const all = yield* Effect.promise(() => answer(asked));
      const judged = (yield* Effect.forEach(chunks(all, 40), (some, at) =>
        judge(`Random${at}`, some, ruled),
      )).flat();
      expect(judged.filter((one) => one.wrong).map(said)).toEqual([]);
      // Enough of them are followed for a proof to have been held to something.
      expect(judged.filter((one) => one.stands !== "refused").length).toBeGreaterThan(RANDOM / 4);
    }).pipe(Effect.provide(NodeServices.layer)) as Effect.Effect<void>,
  900_000,
);

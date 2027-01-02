import * as fs from "node:fs";
import * as Native from "@alchemy.run/domain/Native";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import { generateLists, random } from "../bench/corpus/lists.ts";

// What a proof takes of a list it does not know the items of. Real code is proved, what is near
// to it and not so is broken, and rules written at random are held to the model's own code.

const fixtures = new URL("./fixtures/", import.meta.url);
const scratch = new URL("./fixtures/.lists/", import.meta.url);
const read = (name: string) => fs.readFileSync(new URL(`${name}.model.ts`, fixtures), "utf8");

const check = (name: string, model: string, text: string, limit = 100_000) =>
  Effect.gen(function* () {
    fs.mkdirSync(scratch, { recursive: true });
    const file = new URL(`${name}.model.ts`, scratch);
    fs.writeFileSync(file, text);
    const module = (yield* Effect.promise(() => import(file.pathname))) as Record<string, never>;
    const report = yield* Native.check(module[model]!, {
      source: file,
      apis: [module[`${model}Api`]!],
      cache: false,
      limit,
    });
    expect(report.refuted ?? [], name).toEqual([]);
    const rules = Object.fromEntries(
      report.rules.map((rule) => [rule.name, rule.standing]),
    ) as Record<string, string>;
    return { rules, unread: report.unread ?? [], module, report };
  });

/** The rules of each fixture that do not hold. Every other one is proved. */
const false_ = {
  Lists: ["Cart.AtMostOneLine", "Cart.NoLineIsOfFive", "Team.TheOwnerIsAlone", "Room.NobodyHasTwo"],
  Piles: [
    "Pile.IsNotAddedOnce",
    "Pile.IsNotSummedOnce",
    "Pile.IsNotTheOneFound",
    "Pile.IsNotNeverTwo",
    "Pile.IsNotNoKeyTwice",
    "Pile.IsNotSumBelowTen",
    "Pile.IsNotFirstIsFound",
    "Pile.IsNotBackFindsTheSame",
    "Pile.IsNotRunningTotalReturns",
    "Pile.IsNotNestedSums",
    "Pile.IsNotToggles",
    "Pile.IsNotLastSaid",
    "Pile.IsNotFirstIsLast",
    "Pile.IsNotOneOfEach",
  ],
};

for (const [model, broken] of Object.entries(false_))
  it.effect(
    `every rule of ${model} that holds is proved, and every other is broken`,
    () =>
      Effect.gen(function* () {
        const { rules, unread } = yield* check(model, model, read(model));
        expect(unread).toEqual([]);
        expect(Object.keys(rules)).toEqual(expect.arrayContaining(broken));
        expect(rules).toEqual(
          Object.fromEntries(
            Object.keys(rules).map((rule) => [rule, broken.includes(rule) ? "broken" : "proved"]),
          ),
        );
      }).pipe(Effect.provide(NodeServices.layer)),
    240_000,
  );

type Change = readonly [from: string, to: string];

/** `Lists` with one thing changed that a proof rests on, and the rules it leaves false. */
const changed: Record<string, { readonly change: Change; readonly broken: ReadonlyArray<string> }> =
  {
    "a-key-put-in-twice": {
      change: [" || cart.lines.some((line) => line.sku === cmd.sku)", ""],
      broken: ["Cart.NoSkuTwice"],
    },
    "a-name-put-in-twice": {
      change: [" || team.members.includes(cmd.who)", ""],
      broken: ["Team.NobodyTwice"],
    },
    "the-owner-leaves": {
      change: ["cmd.who === team.owner || ", ""],
      broken: ["Team.TheOwnerIsAMember"],
    },
    "the-last-line-goes": {
      change: ["cart.paid || !cart.lines.some(", "!cart.lines.some("],
      broken: ["Cart.APaidCartIsNotEmpty"],
    },
    "closed-too-soon": {
      change: ["const last = todo.items.every(", "const last = todo.items.some("],
      broken: ["Todo.AClosedListIsDone"],
    },
    "charged-twice-under-a-key": {
      change: ["bill.charges.some((charge) => charge.key === cmd.key)", "false"],
      broken: ["Bill.NoKeyTwice", "Bill.TheTotalIsTheSum"],
    },
    "a-taken-seat-is-taken": {
      change: ["!seat || seat.by !== null || ", "!seat || "],
      broken: ["Room.TakenIsHowManyAre", "Room.AtMostAllAreTaken"],
    },
    "rows-set-out-twice": {
      change: [
        "if (cmd.rows.filter((other) => other.row === row).length > 1) return new RoomRefused();",
        "",
      ],
      broken: ["Room.NoRowTwice"],
    },
  };

for (const [name, { change, broken }] of Object.entries(changed))
  it.effect(
    `with one thing changed, what no longer holds is broken: ${name}`,
    () =>
      Effect.gen(function* () {
        const source = read("Lists");
        expect(source.split(change[0]).length, `${change[0]} is there once`).toBe(2);
        const { rules } = yield* check(
          name,
          "Lists",
          source.replace(change[0], () => change[1]),
        );
        expect(Object.fromEntries(broken.map((rule) => [rule, rules[rule]]))).toEqual(
          Object.fromEntries(broken.map((rule) => [rule, "broken"])),
        );
      }).pipe(Effect.provide(NodeServices.layer)),
    240_000,
  );

// A list more is put in is followed as the name standing for the longer one, so nothing else may
// hold the list by then: what does would be seen to change in JavaScript.
const held: Record<string, string> = {
  "by another name":
    "const kept = [0]; const other = kept; kept.push(1); return other.length === 1;",
  "in an object":
    "const kept = [0]; const all = { kept }; kept.push(1); return all.kept.length === 1;",
  "by a function":
    "const kept = [0]; const many = () => kept.length; kept.push(1); return many() === 1;",
  "by the turn before":
    "const all = [[9]]; const kept = [0]; for (const n of [1, 2]) { kept.push(n); all.push(kept); } return all[1]!.length === 2;",
  "by the loop over it":
    "const kept = [0]; let n = 0; for (const one of kept) { if (n < 3) kept.push(one); n += 1; } return n === 1;",
  "by a name inside":
    "const kept = [0]; { const kept = [5]; kept.push(6); } return kept.length === 3;",
};

it.effect(
  "a list something else holds is not followed once more is put in it",
  () =>
    Effect.gen(function* () {
      const rules = Object.entries(held).map(([name, body]) => `    "${name}": () => { ${body} },`);
      const source = read("Piles").replace(
        /invariants: \{[\s\S]*?\n {2}\},/,
        () => `invariants: {\n${rules.join("\n")}\n  },`,
      );
      const { rules: stands } = yield* check("held", "Piles", source);
      for (const name of Object.keys(held))
        // Each is false. None may be proved, or said to have been checked.
        expect(["skipped", "broken"], name).toContain(stands[`Pile.${name}`]);
    }).pipe(Effect.provide(NodeServices.layer)),
  240_000,
);

it.effect(
  "a rule with more ways through it than are followed says so",
  () =>
    Effect.gen(function* () {
      // Fourteen questions, each answered one way or the other before the next is asked.
      const turns = Array.from(
        { length: 14 },
        (_, at) =>
          `if (p.lines.some((l) => l.price === ${at})) made = { n: made.n + 1, by: "${at}" };`,
      );
      const source = read("Piles").replace(
        /invariants: \{[\s\S]*?\n {2}\},/,
        () =>
          `invariants: { Many: (p) => { let made = { n: 0, by: "" }; ${turns.join(" ")} return made.n <= 14; } },`,
      );
      const { report } = yield* check("many", "Piles", source, 1_000);
      expect(report.rules.map((rule) => [rule.standing, rule.unproved?.split("\n")[0]])).toEqual([
        ["checked", expect.stringContaining("more than 4096 ways through it")],
      ]);
    }).pipe(Effect.provide(NodeServices.layer)),
  240_000,
);

it.effect(
  "a command sent in a loop over a list is sent once for each",
  () =>
    Effect.gen(function* () {
      const { rules } = yield* check("Fan", "Fan", read("Fan"));
      expect(rules).toEqual({
        RungAtMostOnce: "broken",
        NoMoreRingsThanDesks: "broken",
        RungIsCounted: "proved",
      });
    }).pipe(Effect.provide(NodeServices.layer)),
  240_000,
);

const SEEDS = [1, 5, 6, 9, 11, 13, 18, 19];

it.effect(
  "what is proved of a list by rules written at random is so of the model's own code",
  () =>
    Effect.gen(function* () {
      let proved = 0;
      for (const seed of SEEDS) {
        const { rules, module } = yield* check(`F${seed}`, "M", generateLists(seed), 3_000);
        const { initial, invariants, decide, evolve }: Record<string, any> =
          (module.F as any).definition ?? module.F;
        const next = random(seed * 31 + 7);
        const pick = <T>(from: ReadonlyArray<T>): T => from[Math.floor(next() * from.length)]!;
        const mine = Object.keys(rules).filter((rule) => rules[rule] === "proved");
        proved += mine.length;
        const hold = (state: unknown) => {
          for (const rule of mine)
            expect(invariants[rule.replace("F.", "")](state), `F${seed} ${rule}`).toBe(true);
        };
        for (let walk = 0; walk < 400; walk++) {
          let state = initial;
          hold(state);
          for (let at = 0; at < 9; at++) {
            const command = {
              id: "f",
              k: pick(["a", "b", "c"]),
              n: pick([0, 1, 2, 3]),
              m: pick([0, 1, 2, 3]),
              on: pick([true, false]),
            };
            const events = decide[pick(["DoPut", "DoPut", "DoDrop", "DoChange"])](
              state,
              command,
              {},
            );
            for (const event of events) state = evolve[event._tag](state, event, {});
            hold(state);
          }
        }
      }
      expect(proved).toBeGreaterThan(10);
    }).pipe(Effect.provide(NodeServices.layer)),
  600_000,
);

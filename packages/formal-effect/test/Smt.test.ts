import * as Smt from "@alchemy.run/formal-effect/Smt";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";

const question: Smt.Query = {
  declarations: ["(declare-const x Int)"],
  assertions: ["(> x 100)"],
  values: ["x"],
};

it.effect("a meter counts what a solver is asked, and what it answers from memory", () =>
  Effect.gen(function* () {
    const meter = Smt.meter();
    yield* Effect.gen(function* () {
      const solver = yield* Smt.solver;
      yield* solver.check(question);
      yield* solver.check(question);
    }).pipe(Effect.scoped, Effect.provideService(Smt.Metered, meter));
    expect(meter).toMatchObject({ asked: 2, remembered: 1 });
    expect(meter.millis).toBeGreaterThan(0);
  }),
);

it("a question is split into the parts that share no symbol, newest first, each with its inputs renamed", () => {
  const parts = Smt.split({
    declarations: [
      "(declare-const |a| Int)",
      "(declare-const |b| Int)",
      "(declare-const |c| String)",
      "(declare-const |unused| Int)",
    ],
    assertions: ["(> |a| 1)", '(= |c| "|a|")', "(< |b| |a|)", "(> 2 1)"],
    values: ["|c|", "|b|"],
  });
  expect(parts).toEqual([
    { query: { declarations: [], assertions: ["(> 2 1)"], values: [] }, values: [] },
    {
      query: {
        declarations: ["(declare-const |$0| Int)", "(declare-const |$1| Int)"],
        assertions: ["(> |$0| 1)", "(< |$1| |$0|)"],
        values: ["|$1|"],
      },
      values: [1],
    },
    {
      query: {
        declarations: ["(declare-const |$0| String)"],
        // Text in quotes is a string, whatever it looks like.
        assertions: ['(= |$0| "|a|")'],
        values: ["|$0|"],
      },
      values: [0],
    },
  ]);
});

it("a part that declares a function keeps its names", () => {
  const query: Smt.Query = {
    declarations: ["(declare-fun |f| (Int) Int)", "(declare-const |x| Int)"],
    assertions: ["(> (|f| |x|) 1)"],
    values: [],
  };
  expect(Smt.split(query)).toEqual([{ query, values: [] }]);
});

it.effect("the same question of other inputs is answered from memory", () =>
  Effect.gen(function* () {
    const meter = Smt.meter();
    const answers = yield* Effect.gen(function* () {
      const solver = yield* Smt.solver;
      const first = yield* solver.check({
        declarations: ["(declare-const |1.amount| Int)"],
        assertions: ["(> |1.amount| 100)"],
        values: ["|1.amount|"],
      });
      const second = yield* solver.check({
        declarations: ["(declare-const |2.amount| Int)"],
        assertions: ["(> |2.amount| 100)"],
        values: ["|2.amount|"],
      });
      return [first, second] as const;
    }).pipe(Effect.scoped, Effect.provideService(Smt.Metered, meter));
    expect(answers[0]).toMatchObject({ _tag: "Sat" });
    expect(answers[1]).toEqual(answers[0]);
    expect(meter).toMatchObject({ asked: 2, solved: 1, remembered: 1 });
  }),
);

it.effect("a part an earlier question had is answered from memory", () =>
  Effect.gen(function* () {
    const meter = Smt.meter();
    const answers = yield* Effect.gen(function* () {
      const solver = yield* Smt.solver;
      const declarations = ["(declare-const |x| Int)", "(declare-const |y| Int)"];
      const first = yield* solver.check({
        declarations,
        assertions: ["(> |x| 100)"],
        values: ["|x|"],
      });
      const second = yield* solver.check({
        declarations,
        assertions: ["(> |x| 100)", "(< |y| 0)"],
        values: ["|y|", "|x|"],
      });
      const third = yield* solver.check({
        declarations,
        assertions: ["(> |x| 100)", "(< |y| 0)", "(> |y| 0)"],
        values: [],
      });
      return [first, second, third] as const;
    }).pipe(Effect.scoped, Effect.provideService(Smt.Metered, meter));
    const [first, second, third] = answers;
    expect(first).toMatchObject({ _tag: "Sat" });
    expect(second).toMatchObject({ _tag: "Sat" });
    if (first._tag !== "Sat" || second._tag !== "Sat") return;
    expect(second.values[1]).toBe(first.values[0]);
    expect(second.values[0]).toBeLessThan(0);
    expect(third).toEqual({ _tag: "Unsat" });
    // One run for `x`, one for `y` alone, one for `y` both ways.
    expect(meter).toMatchObject({ asked: 3, solved: 3, remembered: 0 });
  }),
);

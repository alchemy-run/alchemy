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

it("a question is split into the parts that share no symbol, newest first", () => {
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
        declarations: ["(declare-const |a| Int)", "(declare-const |b| Int)"],
        assertions: ["(> |a| 1)", "(< |b| |a|)"],
        values: ["|b|"],
      },
      values: [1],
    },
    {
      query: {
        declarations: ["(declare-const |c| String)"],
        assertions: ['(= |c| "|a|")'],
        values: ["|c|"],
      },
      values: [0],
    },
  ]);
});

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

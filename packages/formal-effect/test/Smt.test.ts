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

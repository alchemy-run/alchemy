import * as Prove from "@alchemy.run/domain/Prove";
import * as Check from "@alchemy.run/domain/Prove/internal/Check";
import * as Induction from "@alchemy.run/domain/Prove/internal/Induction";
import * as Smt from "@alchemy.run/domain/Prove/internal/Smt";
import * as Value from "@alchemy.run/domain/Prove/internal/Value";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import { SplitRules } from "./fixtures/SplitRules.aggregate.ts";

// Empty-value queries, batched per-path validity checks, and violated short-circuiting.

it.effect("empty-value queries preserve Sat and Unsat verdicts without returning values", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const solver = yield* Smt.solver;
      const sat = yield* solver.check({
        declarations: ["(declare-const |x| Int)"],
        assertions: ["(= |x| 7)"],
        values: [],
      });
      expect(sat).toEqual({ _tag: "Sat", values: [], fractions: [] });

      const unsat = yield* solver.check({
        declarations: ["(declare-const |x| Int)"],
        assertions: ["(> |x| 0)", "(< |x| 0)"],
        values: [],
      });
      expect(unsat).toEqual({ _tag: "Unsat" });

      const withValue = yield* solver.check({
        declarations: ["(declare-const |x| Int)"],
        assertions: ["(= |x| 7)"],
        values: ["|x|"],
      });
      expect(withValue._tag).toBe("Sat");
      if (withValue._tag === "Sat") {
        expect(withValue.values).toEqual([7]);
      }
    }),
  ),
);

it.effect("holdsAll proves multiple conditions in one query and falls back on any failure", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const real = yield* Smt.solver;
      let calls = 0;
      const counting: Smt.Solver = {
        check: (query) =>
          Effect.sync(() => {
            calls++;
          }).pipe(Effect.andThen(real.check(query))),
      };

      const run = new Value.Run([]);
      const x = run.constant("x", "Int");
      run.assume(`(>= ${x.text} 0)`);
      run.assume(`(<= ${x.text} 10)`);

      // Single condition skips the batch without calling the solver.
      expect(yield* Check.holdsAll(counting, run, [`(>= ${x.text} 0)`])).toBe(false);
      expect(calls).toBe(0);

      // Multiple conditions that all hold prove in one query.
      expect(
        yield* Check.holdsAll(counting, run, [
          `(>= ${x.text} 0)`,
          `(<= ${x.text} 10)`,
          `(< ${x.text} 11)`,
        ]),
      ).toBe(true);
      expect(calls).toBe(1);

      // One failing condition returns false so callers fall back to per-rule counterexamples.
      expect(
        yield* Check.holdsAll(counting, run, [
          `(>= ${x.text} 0)`,
          `(< ${x.text} 5)`,
          `(<= ${x.text} 10)`,
        ]),
      ).toBe(false);
      expect(calls).toBe(2);
    }),
  ),
);

it.effect("holdsAll includes injective-function axioms from the run", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const solver = yield* Smt.solver;
      const run = new Value.Run([]);
      const a = run.constant("a", "Int");
      const b = run.constant("b", "Int");
      const fa = run.apply("f", a, "String", (n) => String(n), undefined, true);
      const fb = run.apply("f", b, "String", (n) => String(n), undefined, true);
      run.assume(`(= ${fa.text} ${fb.text})`);

      // Only the injective axiom makes `(= a b)` follow from `(= (f a) (f b))`.
      expect(
        yield* Check.holdsAll(solver, run, [`(= ${a.text} ${b.text})`, `(= ${fa.text} ${fb.text})`]),
      ).toBe(true);
    }),
  ),
);

it.effect("holdsAll falls back to false when the solver fails", () =>
  Effect.gen(function* () {
    const failing: Smt.Solver = {
      check: () => Effect.fail(new Smt.SolverError({ message: "boom" })),
    };
    const run = new Value.Run([]);
    const x = run.constant("x", "Int");
    expect(yield* Check.holdsAll(failing, run, [`(= ${x.text} 0)`, `(= ${x.text} 1)`])).toBe(false);
  }),
);

it.effect("holdsAll skips string-theory disjunctions but still batches str.len", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const real = yield* Smt.solver;
      let calls = 0;
      const counting: Smt.Solver = {
        check: (query) =>
          Effect.sync(() => {
            calls++;
          }).pipe(Effect.andThen(real.check(query))),
      };

      const lenRun = new Value.Run([]);
      const s = lenRun.constant("s", "String");
      lenRun.assume(`(> (str.len ${s.text}) 0)`);
      expect(
        yield* Check.holdsAll(counting, lenRun, [
          `(>= (str.len ${s.text}) 1)`,
          `(not (= (str.len ${s.text}) 0))`,
        ]),
      ).toBe(true);
      expect(calls).toBe(1);

      const concatRun = new Value.Run([]);
      const a = concatRun.constant("a", "String");
      concatRun.assume(`(= (str.++ ${a.text} "x") "ax")`);
      expect(
        yield* Check.holdsAll(counting, concatRun, [
          `(= ${a.text} "a")`,
          `(> (str.len ${a.text}) 0)`,
        ]),
      ).toBe(false);
      expect(calls).toBe(1);

      const codeRun = new Value.Run([]);
      const c = codeRun.constant("c", "String");
      codeRun.assume(`(= (str.to_code ${c.text}) 65)`);
      expect(
        yield* Check.holdsAll(counting, codeRun, [
          `(>= (str.to_code ${c.text}) 65)`,
          `(<= (str.to_code ${c.text}) 65)`,
        ]),
      ).toBe(false);
      expect(calls).toBe(1);
    }),
  ),
);

it.effect(
  "induction keeps each rule's first counterexample across branches and preserves bounded verdicts",
  () =>
    Effect.gen(function* () {
      const report = yield* Prove.report(SplitRules, {
        source: new URL("./fixtures/SplitRules.aggregate.ts", import.meta.url),
      });
      const verdict = (name: string) =>
        report.invariants
          .find((inv) => inv.name === name)
          ?.commands.find((c) => c.command === "Move")?.verdict;

      expect(report.commands.find((c) => c.command === "Move")?.schema).toEqual({
        _tag: "Proved",
      });
      expect(verdict("FloorKept")).toEqual({ _tag: "Proved" });
      expect(verdict("ANonNegative")).toMatchObject({
        _tag: "Violated",
        counterexample: { command: { mode: 0 } },
      });
      expect(verdict("BNonNegative")).toMatchObject({
        _tag: "Violated",
        counterexample: { command: { mode: 1 } },
      });

      // A bounded run downgrades a batched Proved verdict to Bounded.
      const boundedRun = new Value.Run([]);
      boundedRun.bounds.set("items", 2);
      expect(Induction.within({ _tag: "Proved" }, boundedRun)).toEqual({
        _tag: "Bounded",
        reason: "items was tried with up to 2 items",
      });
    }).pipe(Effect.provide(NodeServices.layer)),
  60_000,
);

import * as Interpreter from "@alchemy.run/formal-effect/Interpreter";
import * as Plugin from "@alchemy.run/formal-effect/Plugin";
import * as Prove from "@alchemy.run/formal-effect/Prove";
import * as Smt from "@alchemy.run/formal-effect/Smt";
import * as Solve from "@alchemy.run/formal-effect/Solve";
import * as Source from "@alchemy.run/formal-effect/Source";
import * as Symbolic from "@alchemy.run/formal-effect/Symbolic";
import * as Value from "@alchemy.run/formal-effect/Value";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Path from "effect/Path";
import { Amount } from "./fixtures/Fee.ts";

// The README's examples, run: what it shows a path to hold and the solver to answer is what they do.

const source = new URL("./fixtures/Fee.ts", import.meta.url);

/** Every path through one function of the fixture, on any amount its schema allows. */
const paths = Effect.fn(function* <A>(
  name: string,
  each: (
    run: Value.Run,
    result: Value.V,
    interpreter: Interpreter.Interpreter,
    site: Value.Site,
  ) => Effect.Effect<A, unknown>,
) {
  const path = yield* Path.Path;
  const loader = yield* Source.loader();
  const module = yield* loader.load(yield* path.fromFileUrl(source));
  const interpreter = yield* Interpreter.make(loader, new Value.Run([]));
  const site: Value.Site = { module, node: module.program };
  const made: Array<A> = [];
  let prefix: ReadonlyArray<number> | undefined = [];
  while (prefix) {
    // One run is one path: the unknowns made on it, and what its branches require.
    const run = new Value.Run(prefix);
    interpreter.current.run = run;
    const input = Symbolic.symbolic(Symbolic.typeOf(Amount)!, "input", run);
    const fn = yield* interpreter.evaluate(
      { type: "Identifier", name, start: 0, end: 0 },
      interpreter.moduleEnv(module),
    );
    made.push(yield* each(run, yield* interpreter.call(fn, [input], site), interpreter, site));
    // The next path flips the last choice this one made.
    prefix = Value.nextPrefix(run.taken);
  }
  return made;
});

it.effect("reading a function on an unknown gives one path for each side of its test", () =>
  Effect.gen(function* () {
    const read = yield* paths("fee", (run, result) =>
      Effect.succeed({ requires: run.conditions.at(-1), result }),
    );
    expect(read).toEqual([
      { requires: "(> |input.amount| 100)", result: Value.num(5) },
      { requires: "(not (> |input.amount| 100))", result: Value.num(0) },
    ]);
  }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect("the solver proves a rule on a path, or gives the input that breaks it", () =>
  Effect.gen(function* () {
    const solver = yield* Smt.solver;
    const answers = yield* paths("feeIsUnderTheAmount", (run, result, interpreter, site) =>
      Effect.gen(function* () {
        // The formula for "the rule holds", and whether any input on this path makes it false.
        const holds = yield* interpreter.truth(result, site);
        const answer = yield* Solve.solve(solver, run, String(holds));
        return answer._tag === "Sat" ? Object.fromEntries(answer.model) : answer._tag;
      }),
    );
    // Over a hundred, a fee of five is under the amount. Otherwise the fee is nothing, which is not under an amount of nothing.
    expect(answers).toEqual(["Unsat", { "|input.amount|": 0 }]);
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.effect("Prove.functions reads every path and runs the real function on an input of each", () =>
  Effect.gen(function* () {
    const [report] = yield* Prove.functions({ source, functions: { fee: Amount } });
    expect(report).toEqual({
      name: "fee",
      paths: 2,
      complete: true,
      unread: [],
      bounded: [],
      compared: 2,
      uncompared: 0,
      unordered: 0,
      differs: [],
      dies: [],
    });
  }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect("a plugin's model says what a function of another library does", () =>
  Effect.gen(function* () {
    const Ledger: Plugin.Plugin = {
      models: {
        "my-ledger:cents": ([dollars], site) =>
          dollars?._tag === "Num"
            ? Effect.succeed(Value.num(dollars.value * 100))
            : Effect.fail(Value.notTranslated(site, "cents of an amount an input holds")),
      },
    };
    const interpreter = yield* Interpreter.make({} as Source.Loader, new Value.Run([])).pipe(
      Effect.provide(Plugin.layer(Ledger)),
    );
    const site = {
      module: { path: "ledger.ts", lineStarts: [0] },
      node: { start: 0 },
    } as unknown as Value.Site;
    const cents = { _tag: "Lib", module: "my-ledger", path: ["cents"] } as Value.V;
    expect(yield* interpreter.call(cents, [Value.num(3)], site)).toEqual(Value.num(300));
    const unread = yield* Effect.flip(interpreter.call(cents, [Value.str("3")], site));
    expect(unread).toMatchObject({ reason: "cents of an amount an input holds" });
  }),
);

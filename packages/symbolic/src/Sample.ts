import * as Arbitrary from "effect/Arbitrary";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as SchemaAST from "effect/SchemaAST";

/** A schema `Arbitrary` can make nothing of. */
class Unmakeable extends Data.TaggedError("Unmakeable")<{}> {}

const made = new WeakMap<SchemaAST.AST, ReadonlyArray<unknown>>();

/** How many values are looked for: a few, so that two of one schema can differ. */
const COUNT = 16;

/** How large the values are that are looked for, in turn: small ones read best. */
const SIZES = [10, 100, 10_000];

/** How many that a check refuses are passed over for one it does not. */
const DISCARDS = 5_000;

/**
 * Values a schema allows, made by effect's own `Arbitrary`, which knows what a check such as a
 * pattern allows. They are the same each time, and for every schema written the same way.
 * Nothing where none is found.
 */
export const valuesOf = (ast: SchemaAST.AST): ReadonlyArray<unknown> => {
  const known = made.get(ast);
  if (known) return known;
  // Each is looked for by itself: a check that is hard to meet gives the few that are found.
  const found = Effect.gen(function* () {
    // It throws of a schema it can make nothing of.
    const of = yield* Effect.try({
      try: () => Arbitrary.schema(Schema.make(SchemaAST.toType(ast))),
      catch: () => new Unmakeable(),
    });
    for (const size of SIZES) {
      const some: Array<unknown> = [];
      for (let seed = 1; seed <= COUNT; seed++) {
        const one = yield* Effect.result(
          Arbitrary.sampleEffect(of, { count: 1, seed, size, maxDiscards: DISCARDS }),
        );
        if (Result.isSuccess(one)) some.push(...one.success);
        // One that is not found at first is not likely to be.
        else if (some.length === 0) break;
      }
      if (some.length > 0) return some;
    }
    return [];
  }).pipe(
    Effect.orElseSucceed((): ReadonlyArray<unknown> => []),
    Effect.runSync,
  );
  const values = [...new Set(found)];
  made.set(ast, values);
  return values;
};

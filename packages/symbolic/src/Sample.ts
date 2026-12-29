import * as Arbitrary from "effect/Arbitrary";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as SchemaAST from "effect/SchemaAST";

/** A schema `Arbitrary` can make nothing of. */
class Unmakeable extends Data.TaggedError("Unmakeable")<{}> {}

const made = new WeakMap<SchemaAST.AST, ReadonlyArray<unknown>>();

/** How many values are looked for: a few, so that two of one schema can differ. */
const COUNT = 16;

/**
 * Values a schema allows, made by effect's own `Arbitrary`, which knows what a check such as a
 * pattern allows. They are the same each time, and for every schema written the same way.
 * Nothing where none is found.
 */
export const valuesOf = (ast: SchemaAST.AST): ReadonlyArray<unknown> => {
  const known = made.get(ast);
  if (known) return known;
  // It throws of a schema it can make nothing of.
  const found = Effect.try({
    try: () => Arbitrary.schema(Schema.make(SchemaAST.toType(ast))),
    catch: () => new Unmakeable(),
  }).pipe(
    Effect.flatMap((of) => Arbitrary.sampleEffect(of, { count: COUNT, seed: 1 })),
    Effect.orElseSucceed((): ReadonlyArray<unknown> => []),
    Effect.runSync,
  );
  const values = [...new Set(found)];
  made.set(ast, values);
  return values;
};

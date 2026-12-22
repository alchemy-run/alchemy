import * as Convex from "@alchemy.run/convex";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";

const Counts = Convex.Table(
  "counts",
  Schema.Struct({ unit: Schema.String, count: Convex.Int64 }),
  (table) => table.index("by_unit", ["unit"]),
);

class NothingToAdd extends Schema.TaggedError<NothingToAdd>()("NothingToAdd", {
  unit: Schema.String,
}) {}

class Total extends Convex.Query<Total>()("tally:total", {
  args: Schema.Struct({ unit: Schema.String }),
  returns: Schema.Struct({ unit: Schema.String, total: Convex.Int64 }),
}) {}
const TotalLive = Layer.succeed(
  Total,
  Effect.fn(function* ({ unit }) {
    const rows = yield* Counts.query((q) => q.withIndex("by_unit", (r) => r.eq("unit", unit)))
      .collect;
    return { unit, total: rows.reduce((sum, { count }) => sum + count, 0n) };
  }),
);

class Add extends Convex.Mutation<Add>()("tally:add", {
  args: Counts.schema,
  error: NothingToAdd,
}) {}
const AddLive = Layer.succeed(
  Add,
  Effect.fn(function* (entry) {
    if (entry.count === 0n) return yield* new NothingToAdd({ unit: entry.unit });
    yield* Counts.insert(entry);
  }),
);

class Check extends Convex.Action<Check>()("check:run", {}) {}
const CheckLive = Layer.succeed(Check, () => Effect.die(new Error("The check broke.")));

export const Tally = Convex.Server("Tally", {
  schema: [Counts],
  functions: [Total, Add, Check],
});
export default Tally.make({ main: import.meta.url }, Layer.mergeAll(TotalLive, AddLive, CheckLive));

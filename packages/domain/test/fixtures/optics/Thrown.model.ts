import * as Domain from "@alchemy.run/domain";
import * as Optic from "effect/Optic";
import * as Schema from "effect/Schema";

export class Chip extends Schema.TaggedClass<Chip>()("Chip", {
  worth: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
}) {}

const State = Schema.Struct({ chip: Chip, lost: Schema.NullOr(Schema.Struct({ a: Schema.Int })) });
const at = Optic.id<typeof State.Type>();
const worth = at.key("chip").compose(Schema.toIso(Chip)).key("worth");

export class Dropped extends Domain.Event("Dropped", {}) {}

export class Drop extends Domain.Command("Drop", {
  input: { id: Schema.String },
  events: [Dropped],
}) {}

/** Rules that throw when they run: each is one the engine has to say it did not run. */
export class Stack extends Domain.Aggregate("Stack", {
  id: Schema.String,
  state: State,
  initial: { chip: new Chip({ worth: 1 }), lost: null },
  invariants: {
    // A key written into an instance: an optic refuses to copy one.
    WritesIntoAnInstance: (state) => at.key("chip").key("worth").replace(2, state).chip.worth === 2,
    // An instance its schema refuses.
    MakesWhatItsSchemaRefuses: (state) => worth.replace(-1, state).chip.worth === -1,
    // A field of nothing.
    ReadsIntoNothing: (state) =>
      (at.key("lost") as unknown as Optic.Lens<typeof State.Type, { readonly a: number }>)
        .key("a")
        .get(state) === 1,
    // A prism has no `get`.
    GetsThroughAPrism: (state) =>
      (Optic.id<Chip>().tag("Chip") as unknown as { get: (chip: Chip) => Chip }).get(state.chip)
        .worth === 1,
    Holds: (state) => worth.get(state) >= 0,
  },
  commands: [Drop],
  keyOf: (cmd) => cmd.id,
  decide: { Drop: () => [new Dropped({})] },
  evolve: { Dropped: (state) => state },
}) {}

export class Stacks extends Domain.Model("Stacks", { aggregates: [Stack] }) {}

export class StacksApi extends Domain.Api("StacksApi", {
  model: Stacks,
  commands: ["Drop"],
  views: [],
  streams: [],
  queries: [],
}) {}

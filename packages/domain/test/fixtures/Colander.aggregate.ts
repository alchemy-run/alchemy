import * as Domain from "@alchemy.run/domain";
import * as Schema from "effect/Schema";

export class Strained extends Domain.Event("Strained", { count: Schema.Int }) {}

export class Strain extends Domain.Command("Strain", {
  input: { id: Schema.String, count: Schema.Int },
  events: [Strained],
}) {}

/** A rule that holds only where `filter` visits the hole a write past the end leaves: `Strain` with 7 breaks it. */
export class Colander extends Domain.Aggregate("Colander", {
  id: Schema.String,
  state: Schema.Struct({ count: Schema.Int }),
  initial: { count: 0 },
  invariants: {
    NotSeven: (colander) => {
      const values: Array<number> = [];
      values[1] = 0;
      return values.filter(() => true).length === 2 || colander.count !== 7;
    },
  },
  commands: [Strain],
  keyOf: (command) => command.id,
  decide: { Strain: (_colander, command) => [new Strained({ count: command.count })] },
  evolve: { Strained: (_colander, event) => ({ count: event.count }) },
}) {}

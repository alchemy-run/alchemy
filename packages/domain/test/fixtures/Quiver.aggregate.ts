import * as Domain from "@alchemy.run/domain";
import * as Schema from "effect/Schema";

export class Nocked extends Domain.Event("Nocked", { count: Schema.Int }) {}

export class Nock extends Domain.Command("Nock", {
  input: { id: Schema.String, count: Schema.Int },
  events: [Nocked],
}) {}

/** A rule that holds only where an array's method hands its function no array: `Nock` with 7 breaks it. */
export class Quiver extends Domain.Aggregate("Quiver", {
  id: Schema.String,
  state: Schema.Struct({ count: Schema.Int }),
  initial: { count: 0 },
  invariants: {
    NotSeven: (quiver) =>
      [0].some((_item, _index, array) => array === undefined) || quiver.count !== 7,
  },
  commands: [Nock],
  keyOf: (command) => command.id,
  decide: { Nock: (_quiver, command) => [new Nocked({ count: command.count })] },
  evolve: { Nocked: (_quiver, event) => ({ count: event.count }) },
}) {}

import * as Domain from "@alchemy.run/domain";
import * as Schema from "effect/Schema";

const Month = Schema.Int.check(Schema.isBetween({ minimum: 24_000, maximum: 119_999 }));

export class Opened extends Domain.Event("Opened", { key: Schema.String }) {}

export class Open extends Domain.Command("Open", {
  input: { month: Month, ownerId: Schema.String },
  events: [Opened],
}) {}

/**
 * A book keyed by a template over a whole number: the month's text, a colon,
 * and the owner. Its rule holds only because a month is written with at
 * least five digits, so proving it needs the exact text of the number.
 */
export class Book extends Domain.Aggregate("Book", {
  id: Schema.String,
  state: Schema.Struct({ key: Schema.NullOr(Schema.String) }),
  initial: { key: null },
  invariants: { KeyHasTheMonth: (book) => book.key === null || book.key.length >= 6 },
  commands: [Open],
  keyOf: (cmd) => `${cmd.month}:${cmd.ownerId}`,
  decide: {
    Open: (_, __, { id }) => [new Opened({ key: id })],
  },
  evolve: {
    Opened: (_, event) => ({ key: event.key }),
  },
}) {}

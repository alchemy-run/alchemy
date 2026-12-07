import * as Domain from "@alchemy.run/domain";
import * as Schema from "effect/Schema";

const Month = Schema.Int.check(Schema.isBetween({ minimum: 24_000, maximum: 119_999 }));

export class Opened extends Domain.Event("Opened", { month: Month, ownerId: Schema.String }) {}

export class Open extends Domain.Command("Open", {
  input: { month: Month, ownerId: Schema.String },
  events: [Opened],
}) {}

/**
 * A book opened once, keyed by a template over the month: the key is the
 * month's text, a colon, and the owner. The prover reads the template
 * exactly (see #4153): a whole number's text is `str.from_int` of the
 * number, so `keyOf` is not reported as failing.
 *
 * Note: the id is a plain string, not a branded `BookId.make(...)` — the
 * prover does not model `.make` on a schema, so a brand would hide the
 * template behaviour under an unrelated "not supported" instead.
 */
export class Book extends Domain.Aggregate("Book", {
  id: Schema.String,
  state: Schema.Struct({ month: Schema.NullOr(Month) }),
  initial: { month: null },
  commands: [Open],
  keyOf: (cmd) => `${cmd.month}:${cmd.ownerId}`,
  decide: {
    Open: (_, command) => [new Opened({ month: command.month, ownerId: command.ownerId })],
  },
  evolve: {
    Opened: (_, event) => ({ month: event.month }),
  },
}) {}

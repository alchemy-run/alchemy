import * as Domain from "@alchemy.run/domain";
import * as Schema from "effect/Schema";
import { Card, WritingCard } from "./Card.decision.ts";

export class Ticked extends Domain.Event("Ticked", {}) {}

export class Full extends Domain.Rejection("Full", {}) {}

export class Tick extends Domain.Command("Tick", {
  input: { id: Schema.String },
  events: [Ticked],
  rejects: [Full],
}) {}

/** A tally nothing but a decision records on. */
export class Tally extends Domain.Aggregate("Tally", {
  id: Schema.String,
  state: Schema.Struct({ n: Schema.Int }),
  initial: { n: 0 },
  invariants: {
    NeverOverThree: (tally) => tally.n <= 3,
  },
  transitions: {
    OnlyGoesUp: ({ before, after }) => after.n > before.n,
  },
  events: [Ticked],
  evolve: { Ticked: (tally) => ({ n: tally.n + 1 }) },
}) {}

/** Ticks a tally up to three and no further. */
export class Ticking extends Domain.Decision(Tick, {
  reads: { tally: Tally },
  keyOf: (cmd) => ({ tally: cmd.id }),
  decide: ({ tally }) => (tally.state.n >= 3 ? new Full() : [tally.record(new Ticked({}))]),
}) {}

/**
 * Two aggregates only decisions record on. The tally's rules are kept by the
 * one decision that writes it. A card's is not: `WritingCard` writes over a
 * card somebody else wrote.
 */
export class Board extends Domain.Model("Board", {
  aggregates: [Card, Tally],
  decisions: [WritingCard, Ticking],
}) {}

export class BoardApi extends Domain.Api("BoardApi", {
  model: Board,
  commands: ["WriteCard", "Tick"],
  views: [],
  streams: [],
  queries: [],
}) {}

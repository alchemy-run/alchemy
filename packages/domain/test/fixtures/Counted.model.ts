import * as Domain from "@alchemy.run/domain";
import * as S from "effect/Schema";

// #4019: the state is built with its schema's `make` from fields the command already
// checked, and the event checks one field more than the state does. The side where `make`
// refuses is one no command reaches.

const Name = S.String.check(S.isMaxLength(64));

export class Counted extends Domain.Event("Counted", {
  n: S.Natural,
  by: Name,
  note: S.NonEmptyString,
}) {}

export class Last extends S.Opaque<Last, { readonly brand: unique symbol }>()(
  S.Struct({ n: S.Natural, by: Name }),
) {}

export class Tally extends Domain.Aggregate("Tally", {
  id: S.String,
  state: Last,
  initial: Last.make({ n: 0, by: "" }),
  invariants: { ATallyIsNeverNegative: (s) => s.n >= 0 },
  events: [Counted],
  evolve: { Counted: (_s, e) => Last.make({ n: e.n, by: e.by }) },
}) {}

export class Count extends Domain.Command("Count", {
  input: { n: S.Natural, by: Name, note: S.NonEmptyString },
  events: [Counted],
  rejects: [],
}) {}

export class Counting extends Domain.Decision(Count, {
  reads: { tally: Tally },
  keyOf: () => ({ tally: "tally" }),
  decide: ({ tally }, cmd) => [
    tally.record(Counted.make({ n: cmd.n, by: cmd.by, note: cmd.note })),
  ],
}) {}

export class Tallies extends Domain.Model("Tallies", {
  aggregates: [Tally],
  decisions: [Counting],
}) {}

export class TalliesApi extends Domain.Api("TalliesApi", {
  model: Tallies,
  commands: ["Count"],
  views: [],
  streams: [],
  queries: [],
}) {}

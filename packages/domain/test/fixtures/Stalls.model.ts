import * as Domain from "@alchemy.run/domain";
import * as Schema from "effect/Schema";

export class Stabled extends Domain.Event("Stabled", { barn: Schema.String }) {}

export class Stable extends Domain.Command("Stable", {
  input: { id: Schema.String, barn: Schema.String },
  events: [Stabled],
}) {}

/** A horse: it is in the barn it was last stabled in. */
export class Horse extends Domain.Aggregate("Horse", {
  id: Schema.String,
  state: Schema.Struct({ barn: Schema.NullOr(Schema.String) }),
  initial: { barn: null },
  commands: [Stable],
  keyOf: (cmd) => cmd.id,
  decide: { Stable: (_, cmd) => [new Stabled({ barn: cmd.barn })] },
  evolve: { Stabled: (_, event) => ({ barn: event.barn }) },
}) {}

/** Counts, under each barn, how often a horse was stabled there. */
export class Barns extends Domain.View("Barns", {
  from: [Horse],
  key: Schema.String,
  keyOf: { Stabled: ({ event }) => event.barn },
  state: Schema.Struct({ stabled: Schema.Int }),
  initial: { stabled: 0 },
  evolve: { Stabled: (barn) => ({ stabled: barn.stabled + 1 }) },
}) {}

/**
 * Rules that say something of every horse and every barn at once. While there is no horse
 * and no barn such a rule holds of nothing, and the first horse stabled is what it is first
 * said of: a proof that takes the rule as held of some other horse, where there is none,
 * takes more than it was given.
 */
export class Stalls extends Domain.Model("Stalls", {
  aggregates: [Horse],
  views: [Barns],
  invariants: {
    // Not so: two horses in two barns.
    EveryHorseIsInEveryBarn: (stalls) =>
      stalls.Barns.every((barn) => stalls.Horse.every((horse) => horse.state.barn === barn.id)),
    // Not so: a horse stabled a second time is in one barn, and the other still counts it.
    EveryBarnHoldsEveryHorse: (stalls) =>
      stalls.Horse.every((horse) => stalls.Barns.every((barn) => barn.id === horse.state.barn)),
    // So: a barn is counted only once a horse was stabled in it.
    NoBarnIsCountedBelowNothing: (stalls) => stalls.Barns.every((barn) => barn.state.stabled >= 0),
  },
}) {}

export class StallsApi extends Domain.Api("StallsApi", {
  model: Stalls,
  commands: ["Stable"],
  views: [],
  streams: [],
  queries: [],
}) {}

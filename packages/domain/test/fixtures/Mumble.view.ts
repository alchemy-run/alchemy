import * as Domain from "@alchemy.run/domain";
import * as Schema from "effect/Schema";

const Amount = Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 2 }));

export class Dropped extends Domain.Event("Dropped", { amount: Amount }) {}

export class Drop extends Domain.Command("Drop", {
  input: { id: Schema.String, amount: Amount },
  events: [Dropped],
}) {}

/** A bowl: one or two are dropped in at a time. */
export class Bowl extends Domain.Aggregate("Bowl", {
  id: Schema.String,
  state: Schema.Struct({ held: Schema.Int }),
  initial: { held: 0 },
  commands: [Drop],
  keyOf: (cmd) => cmd.id,
  decide: { Drop: (_, command) => [new Dropped({ amount: command.amount })] },
  evolve: { Dropped: (bowl, event) => ({ held: bowl.held + event.amount }) },
}) {}

export class CountChanged extends Domain.Event("CountChanged", { amount: Schema.Int }) {}

/** How much each bowl holds, saying so each time. */
export class Count extends Domain.View("Count", {
  from: [Bowl],
  key: Bowl,
  state: Schema.Struct({ amount: Schema.Int }),
  initial: { amount: 0 },
  evolve: { Dropped: (count, event) => ({ amount: count.amount + event.amount }) },
  events: [CountChanged],
  emit: {
    Dropped: (_, { after }) => (after ? new CountChanged({ amount: after.amount }) : undefined),
  },
}) {}

/** The same, except that past two it gives back a word where an event belongs. */
export class Mumbled extends Domain.View("Mumbled", {
  from: [Bowl],
  key: Bowl,
  state: Schema.Struct({ amount: Schema.Int }),
  initial: { amount: 0 },
  evolve: { Dropped: (count, event) => ({ amount: count.amount + event.amount }) },
  events: [CountChanged],
  emit: {
    Dropped: (_, { after }) =>
      after === undefined
        ? undefined
        : after.amount > 2
          ? ("many" as never)
          : new CountChanged({ amount: after.amount }),
  },
}) {}

/** Bowls counted by a view that says an event each time. */
export class Counted extends Domain.Model("Counted", {
  aggregates: [Bowl],
  views: [Count],
  invariants: { NoCountIsBelowNothing: (m) => m.Count.every((count) => count.state.amount >= 0) },
}) {}

export class CountedApi extends Domain.Api("CountedApi", {
  model: Counted,
  commands: ["Drop"],
  views: [],
  streams: [],
  queries: [],
}) {}

/** The same bowls, counted by the view that mumbles: a platform stops there. */
export class Mumbling extends Domain.Model("Mumbling", {
  aggregates: [Bowl],
  views: [Mumbled],
  invariants: {
    NoCountIsBelowNothing: (m) => m.Mumbled.every((count) => count.state.amount >= 0),
  },
}) {}

export class MumblingApi extends Domain.Api("MumblingApi", {
  model: Mumbling,
  commands: ["Drop"],
  views: [],
  streams: [],
  queries: [],
}) {}

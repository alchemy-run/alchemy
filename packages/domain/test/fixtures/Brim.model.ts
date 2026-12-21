import * as Domain from "@alchemy.run/domain";
import * as Schema from "effect/Schema";

const Amount = Schema.Int.check(Schema.isGreaterThan(0));

export class Poured extends Domain.Event("Poured", { amount: Amount }) {}
export class Full extends Domain.Rejection("Full") {}
export class Pour extends Domain.Command("Pour", {
  input: { id: Schema.String, amount: Amount },
  events: [Poured],
  rejects: [Full],
}) {}

/**
 * A glass, poured once. A search takes its numbers from what a schema allows and from
 * the numbers the code compares, and one more than each: the least pour, and 57 and 58.
 * The pour that breaks the rule is none of them. It is the one a solver works out.
 */
export class Glass extends Domain.Aggregate("Glass", {
  id: Schema.String,
  state: Schema.Struct({ level: Schema.Int }),
  initial: { level: 0 },
  invariants: {
    /** Not so: a pour of nineteen. */
    ThreeGlassesAreNeverFiftySeven: (glass) => glass.level + glass.level + glass.level !== 57,
  },
  commands: [Pour],
  keyOf: (cmd) => cmd.id,
  decide: {
    Pour: (glass, cmd) =>
      glass.level === 0 ? [Poured.make({ amount: cmd.amount })] : Full.make({}),
  },
  evolve: { Poured: (_, event) => ({ level: event.amount }) },
}) {}

export class Ticked extends Domain.Event("Ticked", {}) {}
export class Stopped extends Domain.Rejection("Stopped") {}
export class Tick extends Domain.Command("Tick", {
  input: { id: Schema.String },
  events: [Ticked],
  rejects: [Stopped],
}) {}

/** A clock that counts in twos, and stops at twenty. */
export class Clock extends Domain.Aggregate("Clock", {
  id: Schema.String,
  state: Schema.Struct({ count: Schema.Int }),
  initial: { count: 0 },
  invariants: {
    /**
     * So, and no proof of one step: from five a tick makes seven. Five is never reached,
     * and no command takes a number to get there with.
     */
    NeverSeven: (clock) => clock.count !== 7,
  },
  commands: [Tick],
  keyOf: (cmd) => cmd.id,
  decide: {
    Tick: (clock) => (clock.count < 20 ? [Ticked.make({})] : Stopped.make({})),
  },
  evolve: { Ticked: (clock) => ({ count: clock.count + 2 }) },
}) {}

export class Bar extends Domain.Model("Bar", { aggregates: [Glass, Clock] }) {}

export class BarApi extends Domain.Api("BarApi", {
  model: Bar,
  commands: ["Pour", "Tick"],
  views: [],
  streams: [],
  queries: [],
}) {}

import * as Domain from "@alchemy.run/domain";
import * as Schema from "effect/Schema";

export class Pulled extends Domain.Event("Pulled", {}) {}
export class Tripped extends Domain.Event("Tripped", {}) {}
export class Raised extends Domain.Event("Raised", { by: Schema.Int }) {}

export class Pull extends Domain.Command("Pull", {
  input: { id: Schema.String },
  events: [Pulled],
}) {}
export class Trip extends Domain.Command("Trip", {
  input: { id: Schema.String },
  events: [Tripped],
}) {}
export class Raise extends Domain.Command("Raise", {
  input: { id: Schema.String, by: Schema.Int.check(Schema.isGreaterThan(0)) },
  events: [Raised],
}) {}

/**
 * A lever with a height and a catch. Pulling lowers it only once the catch is
 * tripped, so the height stays above nothing exactly as long as the catch is
 * never tripped. It can be: `NeverTripped` is false, and what rests on it is
 * false with it.
 */
export class Lever extends Domain.Aggregate("Lever", {
  id: Schema.String,
  state: Schema.Struct({ height: Schema.Int, tripped: Schema.Boolean, raised: Schema.Int }),
  initial: { height: 0, tripped: false, raised: 0 },
  invariants: {
    /** False: `Trip` trips it. */
    NeverTripped: (lever) => !lever.tripped,
    /** False, and kept by every command from a state where the catch is not tripped. */
    NeverBelowNothing: (lever) => lever.height >= 0,
    /** True whatever the catch does: a raise is by more than nothing. */
    NeverRaisedByLessThanNothing: (lever) => lever.raised >= 0,
  },
  transitions: {
    /** True of every command: nothing lowers what was raised. */
    WhatWasRaisedStays: ({ before, after }) => after.raised >= before.raised,
  },
  commands: [Pull, Trip, Raise],
  keyOf: (cmd) => cmd.id,
  decide: {
    Pull: () => [new Pulled({})],
    Trip: () => [new Tripped({})],
    Raise: (_, cmd) => [new Raised({ by: cmd.by })],
  },
  evolve: {
    Pulled: (lever) => (lever.tripped ? { ...lever, height: lever.height - 1 } : lever),
    Tripped: (lever) => ({ ...lever, tripped: true }),
    Raised: (lever, event) => ({ ...lever, raised: lever.raised + event.by }),
  },
}) {}

export class Levers extends Domain.Model("Levers", { aggregates: [Lever] }) {}

export class LeversApi extends Domain.Api("LeversApi", {
  model: Levers,
  commands: ["Pull", "Trip", "Raise"],
  views: [],
  streams: [],
  queries: [],
}) {}

import * as Domain from "@alchemy.run/domain";
import * as Schema from "effect/Schema";

export class Turned extends Domain.Event("Turned", {}) {}

export class Stuck extends Domain.Event("Stuck", {}) {}

export class Turn extends Domain.Command("Turn", {
  input: { id: Schema.String },
  events: [Turned, Stuck],
}) {}

/**
 * A dial that sticks on its fourth turn. A turn leaves the state as it was,
 * so only how many events the dial holds tells the fourth turn from the first.
 */
export class Dial extends Domain.Aggregate("Dial", {
  id: Schema.String,
  state: Schema.Struct({ stuck: Schema.Boolean }),
  initial: { stuck: false },
  commands: [Turn],
  keyOf: (cmd) => cmd.id,
  decide: {
    Turn: (dial, _command, { version }) =>
      dial.stuck ? [] : version >= 3 ? [new Stuck({})] : [new Turned({})],
  },
  evolve: {
    Turned: (dial) => dial,
    Stuck: () => ({ stuck: true }),
  },
}) {}

export class Dials extends Domain.Model("Dials", {
  aggregates: [Dial],
  invariants: {
    NoDialSticks: (dials) => dials.Dial.every((dial) => !dial.state.stuck),
  },
}) {}

export class DialsApi extends Domain.Api("DialsApi", {
  model: Dials,
  commands: ["Turn"],
  views: [],
  streams: [],
  queries: [],
}) {}

export class Flipped extends Domain.Event("Flipped", {}) {}

export class Flip extends Domain.Command("Flip", {
  input: { id: Schema.String },
  events: [Flipped],
}) {}

/** A switch: on or off, and nothing else. Every sequence of flips leaves one of the two. */
export class Switch extends Domain.Aggregate("Switch", {
  id: Schema.String,
  state: Schema.Struct({ on: Schema.Boolean, broken: Schema.Boolean }),
  initial: { on: false, broken: false },
  commands: [Flip],
  keyOf: (cmd) => cmd.id,
  decide: {
    Flip: () => [new Flipped({})],
  },
  evolve: {
    Flipped: (held) => ({ ...held, on: !held.on }),
  },
}) {}

export class Switches extends Domain.Model("Switches", {
  aggregates: [Switch],
  invariants: {
    NoSwitchBreaks: (switches) => switches.Switch.every((held) => !held.state.broken),
  },
}) {}

export class SwitchesApi extends Domain.Api("SwitchesApi", {
  model: Switches,
  commands: ["Flip"],
  views: [],
  streams: [],
  queries: [],
}) {}

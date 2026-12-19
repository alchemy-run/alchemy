import * as Domain from "@alchemy.run/domain";
import * as Schema from "effect/Schema";

const Weight = Schema.Int.check(Schema.isGreaterThan(0));

export class Loaded extends Domain.Event("Loaded", { weight: Weight }) {}

export class Pan extends Domain.Aggregate("Pan", {
  id: Schema.String,
  state: Schema.Struct({ holds: Schema.Int }),
  initial: { holds: 0 },
  events: [Loaded],
  evolve: { Loaded: (pan, event) => ({ holds: pan.holds + event.weight }) },
}) {}

/** The other pan: a decision reads two aggregates, and each by its own name. */
export class Pan2 extends Domain.Aggregate("Pan2", {
  id: Schema.String,
  state: Schema.Struct({ holds: Schema.Int }),
  initial: { holds: 0 },
  events: [Loaded],
  evolve: { Loaded: (pan, event) => ({ holds: pan.holds + event.weight }) },
}) {}

export class Load extends Domain.Command("Load", {
  input: { left: Schema.String, right: Schema.String, weight: Weight },
  events: [Loaded],
  rejects: [],
}) {}

/**
 * Loads the left pan of a scale. A weight over fifty is too much for one pan,
 * and the rest of it goes on the right: one rule says the right pan is left
 * alone, and holds only of the weights nobody thinks to try.
 */
export class Loading extends Domain.Decision(Load, {
  reads: { left: Pan, right: Pan2 },
  keyOf: (cmd) => ({ left: cmd.left, right: cmd.right }),
  decide: ({ left, right }, cmd) =>
    cmd.weight > 50
      ? [
          left.record(new Loaded({ weight: 50 })),
          right.record(new Loaded({ weight: cmd.weight - 50 })),
        ]
      : [left.record(new Loaded({ weight: cmd.weight }))],
  transitions: {
    /** True: what goes on is the whole weight. */
    TheWholeWeightGoesOn: ({ before, after, command }) =>
      after.left.holds + after.right.holds ===
      before.left.holds + before.right.holds + command.weight,
    /** False of a weight over fifty. */
    TheRightPanIsLeftAlone: ({ before, after }) => after.right.holds === before.right.holds,
  },
}) {}

const total = (weights: ReadonlyArray<number>) => weights.reduce((sum, weight) => sum + weight, 0);

export class Scale extends Domain.Model("Scale", {
  aggregates: [Pan, Pan2],
  decisions: [Loading],
  invariants: {
    /** True: a decision loads two pans at once, and what both hold is what was loaded. */
    ThePansHoldWhatWasLoaded: (scale) =>
      total(scale.Pan.map((pan) => pan.state.holds)) +
        total(scale.Pan2.map((pan) => pan.state.holds)) ===
      total(scale.Pan.flatMap((pan) => pan.events.map((event) => event.weight))) +
        total(scale.Pan2.flatMap((pan) => pan.events.map((event) => event.weight))),
    /** False of a weight over fifty. */
    TheRightPansHoldNothing: (scale) => total(scale.Pan2.map((pan) => pan.state.holds)) === 0,
  },
}) {}

export class ScaleApi extends Domain.Api("ScaleApi", {
  model: Scale,
  commands: ["Load"],
  views: [],
  streams: [],
  queries: [],
}) {}

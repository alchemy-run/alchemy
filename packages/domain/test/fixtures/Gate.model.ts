import * as Domain from "@alchemy.run/domain";
import * as DateTime from "effect/DateTime";
import * as Schema from "effect/Schema";

export class Armed extends Domain.Event("Armed", {}) {}

export class Fired extends Domain.Event("Fired", {}) {}

export class Arm extends Domain.Command("Arm", {
  input: { id: Schema.String },
  events: [Armed],
}) {}

export class Fire extends Domain.Command("Fire", {
  input: { id: Schema.String },
  events: [Fired],
}) {}

/** The time a gate may still be fired before. */
const EARLY = DateTime.makeUnsafe(3000);

/** The time after which arming a gate is late. */
const LATE = DateTime.makeUnsafe(5000);

export class Gate extends Domain.Aggregate("Gate", {
  id: Schema.String,
  state: Schema.Struct({ armed: Schema.Boolean, fired: Schema.Boolean }),
  initial: { armed: false, fired: false },
  commands: [Arm, Fire],
  keyOf: (cmd) => cmd.id,
  decide: {
    // Armed late or early, the gate records the same: only the clock differs.
    Arm: (gate, _command, { now }) =>
      gate.armed ? [] : DateTime.isGreaterThan(now, LATE) ? [new Armed({})] : [new Armed({})],
    Fire: (gate, _command, { now }) =>
      gate.armed && !gate.fired && DateTime.isLessThan(now, EARLY) ? [new Fired({})] : [],
  },
  evolve: {
    Armed: (gate) => ({ ...gate, armed: true }),
    Fired: (gate) => ({ ...gate, fired: true }),
  },
}) {}

/**
 * A gate nobody is meant to fire. It fires only early, so only after it was
 * armed early: armed late, it holds the same state, and time does not run
 * back. The two are told apart by the clock alone.
 */
export class Gates extends Domain.Model("Gates", {
  aggregates: [Gate],
  invariants: {
    NoGateFires: (gates) => gates.Gate.every((gate) => !gate.state.fired),
  },
}) {}

export class GatesApi extends Domain.Api("GatesApi", {
  model: Gates,
  commands: ["Arm", "Fire"],
  views: [],
  streams: [],
  queries: [],
}) {}

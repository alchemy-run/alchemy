import * as Domain from "@alchemy.run/domain";
import * as Schema from "effect/Schema";

export class Drove extends Domain.Event("Drove", { by: Schema.Int }) {}
export class Parked extends Domain.Rejection("Parked") {}
export class Drive extends Domain.Command("Drive", {
  input: { id: Schema.String, by: Schema.Int },
  events: [Drove],
  rejects: [Parked],
}) {}

/**
 * Miles driven, as a whole number. JavaScript holds a whole number exactly up to
 * 9007199254740991: one more than that, and adding one gives the same number back. A drive
 * is of any whole number of miles, so two long ones take the odometer past there.
 */
export class Odometer extends Domain.Aggregate("Odometer", {
  id: Schema.String,
  state: Schema.Struct({ miles: Schema.Int }),
  initial: { miles: 0 },
  transitions: {
    /** True of every number held exactly, and false past them. */
    ADriveMoves: ({ before, after }) => after.miles > before.miles,
  },
  commands: [Drive],
  keyOf: (cmd) => cmd.id,
  decide: {
    Drive: (_odometer, cmd) => (cmd.by < 1 ? Parked.make({}) : [Drove.make({ by: cmd.by })]),
  },
  evolve: { Drove: (odometer, event) => ({ miles: odometer.miles + event.by }) },
}) {}

export class Hopped extends Domain.Event("Hopped", { by: Schema.Int }) {}
export class Worn extends Domain.Rejection("Worn") {}
export class Hop extends Domain.Command("Hop", {
  input: { id: Schema.String, by: Schema.Int },
  events: [Hopped],
  rejects: [Worn],
}) {}

/** The same, on a meter that stops at a thousand: no hop takes it past what is held exactly. */
export class Trip extends Domain.Aggregate("Trip", {
  id: Schema.String,
  state: Schema.Struct({ miles: Schema.Int }),
  initial: { miles: 0 },
  transitions: {
    AHopMoves: ({ before, after }) => after.miles > before.miles,
  },
  commands: [Hop],
  keyOf: (cmd) => cmd.id,
  decide: {
    Hop: (trip, cmd) =>
      cmd.by < 1 || trip.miles + cmd.by > 1000 ? Worn.make({}) : [Hopped.make({ by: cmd.by })],
  },
  evolve: { Hopped: (trip, event) => ({ miles: trip.miles + event.by }) },
}) {}

export class Garage extends Domain.Model("Garage", { aggregates: [Odometer, Trip] }) {}

export class GarageApi extends Domain.Api("GarageApi", {
  model: Garage,
  commands: ["Drive", "Hop"],
  views: [],
  streams: [],
  queries: [],
}) {}

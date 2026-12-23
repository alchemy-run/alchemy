import * as Domain from "@alchemy.run/domain";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

export class VanParked extends Domain.Event("VanParked", { garage: Schema.String }) {}

export class VanMoved extends Domain.Event("VanMoved", {
  from: Schema.String,
  to: Schema.String,
}) {}

export class NoSuchMove extends Domain.Rejection("NoSuchMove", {}) {}

export class ParkVan extends Domain.Command("ParkVan", {
  input: { id: Schema.String, garage: Schema.String },
  events: [VanParked],
  rejects: [NoSuchMove],
}) {}

export class MoveVan extends Domain.Command("MoveVan", {
  input: { id: Schema.String, to: Schema.String },
  events: [VanMoved],
  rejects: [NoSuchMove],
}) {}

/** A van, and the garage it stands in. */
export class Van extends Domain.Aggregate("Van", {
  id: Schema.String,
  state: Schema.Struct({ garage: Schema.NullOr(Schema.String) }),
  initial: { garage: null },
  commands: [ParkVan, MoveVan],
  keyOf: (cmd) => cmd.id,
  decide: {
    ParkVan: (van, cmd) =>
      van.garage === null ? [new VanParked({ garage: cmd.garage })] : new NoSuchMove(),
    MoveVan: (van, cmd) =>
      van.garage !== null && van.garage !== cmd.to
        ? [new VanMoved({ from: van.garage, to: cmd.to })]
        : new NoSuchMove(),
  },
  evolve: {
    VanParked: (_, event) => ({ garage: event.garage }),
    VanMoved: (_, event) => ({ garage: event.to }),
  },
}) {}

/** A garage took its second van. */
export class GarageFilled extends Domain.Event("GarageFilled", { vans: Schema.Int }) {}

/**
 * The vans in each garage, by the id of each. A move goes to two keys: the
 * garage the van left, which is dropped once it is empty, and the one it
 * came to.
 */
export class Garages extends Domain.View("Garages", {
  from: [Van],
  key: Schema.String,
  keyOf: {
    VanParked: ({ event }) => event.garage,
    VanMoved: {
      left: ({ event }) => event.from,
      came: ({ event }) => event.to,
    },
  },
  state: Schema.Struct({ vans: Schema.Record(Schema.String, Schema.Boolean) }),
  initial: { vans: {} },
  evolve: {
    VanParked: (garage, _, { source }) => ({ vans: { ...garage.vans, [source.id]: true } }),
    VanMoved: {
      left: (garage, _, { source }) => {
        const { [source.id]: _gone, ...rest } = garage.vans;
        return Object.keys(rest).length === 0 ? null : { vans: rest };
      },
      came: (garage, _, { source }) => ({ vans: { ...garage.vans, [source.id]: true } }),
    },
  },
  events: [GarageFilled],
  emit: {
    VanParked: (_, { after }) =>
      after && Object.keys(after.vans).length === 2 ? new GarageFilled({ vans: 2 }) : undefined,
    VanMoved: {
      came: (_, { after }) =>
        after && Object.keys(after.vans).length === 2 ? new GarageFilled({ vans: 2 }) : undefined,
    },
  },
}) {}

/** Every garage that filled, written outside the model: it reads the view, and is keyed as it is. */
export class Notices extends Domain.Projection("Notices", {
  from: [Garages],
  key: Schema.String,
  on: [GarageFilled],
}) {}

export const NoticesLive = Notices.toLayer(Effect.succeed(() => Effect.void));

/**
 * A fleet of vans. Three of its rules are true: a garage holds the vans that
 * stand in it, none is kept empty, and every full one was noticed. One is
 * not: two vans can stand in one garage.
 */
export class Fleet extends Domain.Model("Fleet", {
  aggregates: [Van],
  views: [Garages],
  projections: [Notices],
  invariants: {
    AGarageHoldsItsVans: (fleet) =>
      fleet.Van.every(
        (van) =>
          van.state.garage === null ||
          fleet.Garages.some(
            (garage) => garage.id === van.state.garage && garage.state.vans[van.id] === true,
          ),
      ) &&
      fleet.Garages.every(
        (garage) =>
          Object.keys(garage.state.vans).length ===
          fleet.Van.filter((van) => van.state.garage === garage.id).length,
      ),
    NoGarageIsKeptEmpty: (fleet) =>
      fleet.Garages.every((garage) => Object.keys(garage.state.vans).length > 0),
    AFullGarageWasNoticed: (fleet) =>
      fleet.Garages.every(
        (garage) =>
          Object.keys(garage.state.vans).length < 2 ||
          fleet.Notices.some((notice) => notice.id === garage.id),
      ),
    NoGarageHoldsTwo: (fleet) =>
      fleet.Garages.every((garage) => Object.keys(garage.state.vans).length < 2),
  },
}) {}

export class FleetApi extends Domain.Api("FleetApi", {
  model: Fleet,
  commands: ["ParkVan", "MoveVan"],
  views: [],
  streams: [],
  queries: [],
}) {}

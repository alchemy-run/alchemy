import * as Domain from "@alchemy.run/domain";
import * as Schema from "effect/Schema";

export class ParcelShipped extends Domain.Event("ParcelShipped", {}) {}
export class ParcelLost extends Domain.Event("ParcelLost", {}) {}
export class LabelPrinted extends Domain.Event("LabelPrinted", {}) {}

export class Lose extends Domain.Command("Lose", {
  input: { id: Schema.String },
  events: [ParcelLost],
}) {}

/** A parcel: shipped by the decision that prints its label, and never unshipped. */
export class Parcel extends Domain.Aggregate("Parcel", {
  id: Schema.String,
  state: Schema.Struct({ shipped: Schema.Boolean, lost: Schema.Boolean }),
  initial: { shipped: false, lost: false },
  commands: [Lose],
  keyOf: (cmd) => cmd.id,
  events: [ParcelShipped],
  decide: {
    Lose: (parcel) => (parcel.lost ? [] : [new ParcelLost({})]),
  },
  evolve: {
    ParcelShipped: (parcel) => ({ ...parcel, shipped: true }),
    ParcelLost: (parcel) => ({ ...parcel, lost: true }),
  },
}) {}

/** The label of the parcel with the same id. */
export class Label extends Domain.Aggregate("Label", {
  id: Schema.String,
  state: Schema.Struct({ printed: Schema.Boolean }),
  initial: { printed: false },
  commands: [],
  keyOf: () => "",
  events: [LabelPrinted],
  decide: {},
  evolve: {
    LabelPrinted: () => ({ printed: true }),
  },
}) {}

export class ShipParcel extends Domain.Command("ShipParcel", {
  input: { id: Schema.String },
  events: [ParcelShipped, LabelPrinted],
}) {}

/** Ships a parcel and prints its label, together. */
export class Ship extends Domain.Decision(ShipParcel, {
  reads: { parcel: Parcel, label: Label },
  keyOf: (cmd) => ({ parcel: cmd.id, label: cmd.id }),
  decide: ({ parcel, label }) => [
    parcel.record(new ParcelShipped({})),
    label.record(new LabelPrinted({})),
  ],
}) {}

/**
 * Parcels and their labels. The rules say of every label something of the
 * parcel that goes with it: one instance found among all the others.
 */
export class Post extends Domain.Model("Post", {
  aggregates: [Parcel, Label],
  decisions: [Ship],
  invariants: {
    /** A printed label is of a parcel that was shipped: the decision does both. */
    APrintedLabelHasAShippedParcel: (post) =>
      post.Label.every(
        (label) =>
          !label.state.printed ||
          post.Parcel.some((parcel) => parcel.id === label.id && parcel.state.shipped),
      ),
    /** False: a parcel can be lost after its label is printed. Two commands break it. */
    APrintedLabelHasAParcelThatIsNotLost: (post) =>
      post.Label.every(
        (label) =>
          !label.state.printed ||
          post.Parcel.some((parcel) => parcel.id === label.id && !parcel.state.lost),
      ),
    /** True of the two parcels a search makes: of three, one has no label printed. */
    EveryParcelButTwoIsShipped: (post) =>
      post.Parcel.filter((parcel) => !parcel.state.shipped).length <= 2,
  },
}) {}

export class PostApi extends Domain.Api("PostApi", {
  model: Post,
  commands: ["Lose", "ShipParcel"],
  views: [],
  streams: [],
  queries: [],
}) {}

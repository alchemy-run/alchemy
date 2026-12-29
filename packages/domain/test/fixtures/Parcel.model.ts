import * as Domain from "@alchemy.run/domain";
import * as DateTime from "effect/DateTime";
import * as Schema from "effect/Schema";

export class Posted extends Domain.Event("Posted", {
  at: Schema.DateTimeUtc,
  local: Schema.DateTimeZoned,
}) {}
export class Post extends Domain.Command("Post", {
  input: { parcelId: Schema.String },
  events: [Posted],
}) {}

/** A parcel that keeps when it was posted, in UTC and where it was posted from. */
export class Parcel extends Domain.Aggregate("Parcel", {
  id: Schema.String,
  state: Schema.Struct({
    at: Schema.NullOr(Schema.DateTimeUtc),
    local: Schema.NullOr(Schema.DateTimeZoned),
  }),
  initial: { at: null, local: null },
  commands: [Post],
  keyOf: (command) => command.parcelId,
  invariants: {
    BothAreOneMoment: (parcel) =>
      parcel.at === null ||
      parcel.local === null ||
      parcel.at.epochMilliseconds === parcel.local.epochMilliseconds,
  },
  decide: {
    Post: (parcel, _, { now }) =>
      parcel.at === null
        ? [new Posted({ at: now, local: DateTime.makeZonedUnsafe(now, { timeZone: 3_600_000 }) })]
        : [],
  },
  evolve: { Posted: (_, { at, local }) => ({ at, local }) },
}) {}

export class Parcels extends Domain.Model("Parcels", { aggregates: [Parcel] }) {}

export class ParcelsApi extends Domain.Api("ParcelsApi", {
  model: Parcels,
  commands: ["Post"],
  views: [],
  streams: [],
  queries: [],
}) {}

import * as Domain from "@alchemy.run/domain";
import * as DateTime from "effect/DateTime";
import * as Schema from "effect/Schema";

export class Posted extends Domain.Event("Posted", {
  at: Schema.DateTimeUtc,
  local: Schema.DateTimeZoned,
}) {}
export class Post extends Domain.Command("Post", {
  input: { postmarkId: Schema.String },
  events: [Posted],
}) {}

/** A postmark: it keeps when something was posted, in UTC and where it was posted from. */
export class Postmark extends Domain.Aggregate("Postmark", {
  id: Schema.String,
  state: Schema.Struct({
    at: Schema.NullOr(Schema.DateTimeUtc),
    local: Schema.NullOr(Schema.DateTimeZoned),
  }),
  initial: { at: null, local: null },
  commands: [Post],
  keyOf: (command) => command.postmarkId,
  invariants: {
    BothAreOneMoment: (mark) =>
      mark.at === null ||
      mark.local === null ||
      mark.at.epochMilliseconds === mark.local.epochMilliseconds,
  },
  decide: {
    Post: (mark, _, { now }) =>
      mark.at === null
        ? [new Posted({ at: now, local: DateTime.makeZonedUnsafe(now, { timeZone: 3_600_000 }) })]
        : [],
  },
  evolve: { Posted: (_, { at, local }) => ({ at, local }) },
}) {}

export class Postmarks extends Domain.Model("Postmarks", { aggregates: [Postmark] }) {}

export class PostmarksApi extends Domain.Api("PostmarksApi", {
  model: Postmarks,
  commands: ["Post"],
  views: [],
  streams: [],
  queries: [],
}) {}

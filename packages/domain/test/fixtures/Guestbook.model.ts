import * as Domain from "@alchemy.run/domain";
import * as DateTime from "effect/DateTime";
import * as Schema from "effect/Schema";

export class Signed extends Domain.Event("Signed", { at: Schema.Number }) {}

export class Sign extends Domain.Command("Sign", {
  input: { id: Schema.String },
  events: [Signed],
}) {}

export class Guestbook extends Domain.Aggregate("Guestbook", {
  id: Schema.String,
  state: Schema.Struct({ signatures: Schema.Int }),
  initial: { signatures: 0 },
  commands: [Sign],
  keyOf: (command) => command.id,
  decide: {
    Sign: (_book, _command, { now }) => [new Signed({ at: DateTime.toEpochMillis(now) })],
  },
  evolve: {
    Signed: (book) => ({ signatures: book.signatures + 1 }),
  },
}) {}

export class Visits extends Domain.Model("Visits", {
  aggregates: [Guestbook],
}) {}

export class VisitsApi extends Domain.Api("VisitsApi", {
  model: Visits,
  commands: ["Sign"],
  views: [],
  streams: [],
  queries: [],
}) {}

import * as Domain from "@alchemy.run/domain";
import * as DateTime from "effect/DateTime";
import * as Schema from "effect/Schema";

/** When a `Story` starts its clock, unless told otherwise. */
const OPENED = 1_767_225_600_000; // 2026-01-01T00:00:00.000Z

/** A day, in milliseconds. */
const DAY = 86_400_000;

export class Signed extends Domain.Event("Signed", { at: Schema.Number }) {}

export class Sign extends Domain.Command("Sign", {
  input: { id: Schema.String },
  events: [Signed],
}) {}

/** A book that keeps the time each signature was made at: the `now` its `decide` is given. */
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

const signedOn = (
  visits: { readonly Guestbook: ReadonlyArray<{ readonly events: ReadonlyArray<unknown> }> },
  at: number,
) =>
  visits.Guestbook.some((book) =>
    book.events.some((event) => (event as { readonly at?: number }).at === at),
  );

export class Visits extends Domain.Model("Visits", {
  aggregates: [Guestbook],
  sometimes: {
    // What a run records is what the engine reads: a signature made when the clock starts.
    SignedTheDayItOpened: (visits) => signedOn(visits, OPENED),
  },
}) {}

/** The same book, where a signature is also looked for a day after it opened. */
export class LaterVisits extends Domain.Model("LaterVisits", {
  aggregates: [Guestbook],
  sometimes: {
    SignedTheDayItOpened: (visits) => signedOn(visits, OPENED),
    SignedTheNextDay: (visits) => signedOn(visits, OPENED + DAY),
  },
}) {}

export class VisitsApi extends Domain.Api("VisitsApi", {
  model: Visits,
  commands: ["Sign"],
  views: [],
  streams: [],
  queries: [],
}) {}

export class LaterVisitsApi extends Domain.Api("LaterVisitsApi", {
  model: LaterVisits,
  commands: ["Sign"],
  views: [],
  streams: [],
  queries: [],
}) {}

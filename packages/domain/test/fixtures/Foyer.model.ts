import * as Domain from "@alchemy.run/domain";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

export class PatronCame extends Domain.Event("PatronCame", { hall: Schema.String }) {}
export class PatronSeated extends Domain.Event("PatronSeated", {}) {}
export class PatronTurnedAway extends Domain.Event("PatronTurnedAway", {}) {}
export class NotQueued extends Domain.Rejection("NotQueued", {}) {}

export class ComeIn extends Domain.Command("ComeIn", {
  input: { id: Schema.String, hall: Schema.String },
  events: [PatronCame],
  rejects: [NotQueued],
}) {}
export class SeatPatron extends Domain.Command("SeatPatron", {
  input: { id: Schema.String },
  events: [PatronSeated],
  rejects: [NotQueued],
}) {}
export class TurnPatronAway extends Domain.Command("TurnPatronAway", {
  input: { id: Schema.String },
  events: [PatronTurnedAway],
  rejects: [NotQueued],
}) {}

/** Someone who came to a hall: queued until an usher seats them or turns them away. */
export class Patron extends Domain.Aggregate("Patron", {
  id: Schema.String,
  state: Schema.Union([
    Schema.TaggedStruct("Out", {}),
    Schema.TaggedStruct("Queued", { hall: Schema.String }),
    Schema.TaggedStruct("Seated", { hall: Schema.String }),
    Schema.TaggedStruct("Away", { hall: Schema.String }),
  ]),
  initial: { _tag: "Out" },
  commands: [ComeIn, SeatPatron, TurnPatronAway],
  keyOf: (cmd) => cmd.id,
  decide: {
    ComeIn: (patron, cmd) =>
      patron._tag === "Out" ? [new PatronCame({ hall: cmd.hall })] : new NotQueued(),
    SeatPatron: (patron) => (patron._tag === "Queued" ? [new PatronSeated({})] : new NotQueued()),
    TurnPatronAway: (patron) =>
      patron._tag === "Queued" ? [new PatronTurnedAway({})] : new NotQueued(),
  },
  evolve: {
    PatronCame: (_, event) => ({ _tag: "Queued" as const, hall: event.hall }),
    PatronSeated: (patron) =>
      patron._tag === "Queued" ? { _tag: "Seated" as const, hall: patron.hall } : patron,
    PatronTurnedAway: (patron) =>
      patron._tag === "Queued" ? { _tag: "Away" as const, hall: patron.hall } : patron,
  },
}) {}

/** How many came to each hall. */
export class Turnstile extends Domain.View("Turnstile", {
  from: [Patron],
  key: Schema.String,
  keyOf: { PatronCame: ({ event }) => event.hall },
  state: Schema.Struct({ came: Schema.Int }),
  initial: { came: 0 },
  evolve: { PatronCame: (hall) => ({ came: hall.came + 1 }) },
}) {}

/** Seats a patron while their hall has had no more than one, and turns the rest away. */
export class Attendant extends Domain.Policy("Attendant", { from: Patron, on: [PatronCame] }) {}

export const AttendantLive = Attendant.toLayer(
  Effect.gen(function* () {
    const patrons = yield* Patron;
    const turnstile = yield* Turnstile;
    return Effect.fn(function* ({ source, event }) {
      const hall = Option.getOrUndefined(yield* turnstile.get(event.hall).pipe(Effect.orDie));
      const came = hall === undefined ? 0 : hall.came;
      const next =
        came <= 1 ? new SeatPatron({ id: source.id }) : new TurnPatronAway({ id: source.id });
      yield* patrons.send(next).pipe(Effect.catchTag("NotQueued", () => Effect.void));
    });
  }),
);

/**
 * A foyer whose attendant reads a view to decide: a hall seats its first patron and turns
 * the next away. No patron is left queued, and no hall seats two. One rule is false: two
 * patrons can both be counted before either is seen to, and then both are turned away.
 */
export class Foyer extends Domain.Model("Foyer", {
  aggregates: [Patron],
  views: [Turnstile],
  policies: [Attendant],
  invariants: {
    NoPatronIsLeftQueued: (foyer) => foyer.Patron.every((patron) => patron.state._tag !== "Queued"),
    NoHallSeatsTwo: (foyer) =>
      foyer.Turnstile.every(
        (hall) =>
          foyer.Patron.filter(
            (patron) => patron.state._tag === "Seated" && patron.state.hall === hall.id,
          ).length <= 1,
      ),
    AHallThatHadPatronsSeatedOne: (foyer) =>
      foyer.Turnstile.every((hall) =>
        foyer.Patron.some(
          (patron) => patron.state._tag === "Seated" && patron.state.hall === hall.id,
        ),
      ),
  },
}) {}

export class FoyerApi extends Domain.Api("FoyerApi", {
  model: Foyer,
  commands: ["ComeIn"],
  views: [],
  streams: [],
  queries: [],
}) {}

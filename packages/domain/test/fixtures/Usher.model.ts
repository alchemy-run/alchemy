import * as Domain from "@alchemy.run/domain";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

export class GuestCame extends Domain.Event("GuestCame", { hall: Schema.String }) {}
export class GuestSeated extends Domain.Event("GuestSeated", {}) {}
export class GuestTurnedAway extends Domain.Event("GuestTurnedAway", {}) {}
export class NotWaiting extends Domain.Rejection("NotWaiting", {}) {}

export class Arrive extends Domain.Command("Arrive", {
  input: { id: Schema.String, hall: Schema.String },
  events: [GuestCame],
  rejects: [NotWaiting],
}) {}
export class SeatGuest extends Domain.Command("SeatGuest", {
  input: { id: Schema.String },
  events: [GuestSeated],
  rejects: [NotWaiting],
}) {}
export class TurnAway extends Domain.Command("TurnAway", {
  input: { id: Schema.String },
  events: [GuestTurnedAway],
  rejects: [NotWaiting],
}) {}

export class Guest extends Domain.Aggregate("Guest", {
  id: Schema.String,
  state: Schema.Struct({
    hall: Schema.NullOr(Schema.String),
    is: Schema.Literals(["out", "waiting", "seated", "away"]),
  }),
  initial: { hall: null, is: "out" },
  commands: [Arrive, SeatGuest, TurnAway],
  keyOf: (cmd) => cmd.id,
  decide: {
    Arrive: (guest, cmd) =>
      guest.is === "out" ? [new GuestCame({ hall: cmd.hall })] : new NotWaiting(),
    SeatGuest: (guest) => (guest.is === "waiting" ? [new GuestSeated({})] : new NotWaiting()),
    TurnAway: (guest) => (guest.is === "waiting" ? [new GuestTurnedAway({})] : new NotWaiting()),
  },
  evolve: {
    GuestCame: (_, event) => ({ hall: event.hall, is: "waiting" as const }),
    GuestSeated: (guest) => ({ ...guest, is: "seated" as const }),
    GuestTurnedAway: (guest) => ({ ...guest, is: "away" as const }),
  },
}) {}

/** Counts each guest under the hall the guest came to. */
export class Doors extends Domain.View("Doors", {
  from: [Guest],
  key: Schema.String,
  keyOf: { GuestCame: ({ event }) => event.hall },
  state: Schema.Struct({ came: Schema.Int }),
  initial: { came: 0 },
  evolve: { GuestCame: (door) => ({ came: door.came + 1 }) },
}) {}

/** Seats a guest while their hall has had no more than one, and turns the rest away. */
export class Usher extends Domain.Policy("Usher", { from: Guest, on: [GuestCame] }) {}

export const UsherLive = Usher.toLayer(
  Effect.gen(function* () {
    const guests = yield* Guest;
    const doors = yield* Doors;
    return Effect.fn(function* ({ source, event }) {
      const door = Option.getOrUndefined(yield* doors.get(event.hall).pipe(Effect.orDie));
      const next =
        (door?.came ?? 0) <= 1 ? new SeatGuest({ id: source.id }) : new TurnAway({ id: source.id });
      yield* guests.send(next).pipe(Effect.catchTag("NotWaiting", () => Effect.void));
    });
  }),
);

/**
 * A theatre whose usher reads a view to decide: a hall seats its first guest
 * and turns the next away. One rule says a hall that had guests seated one.
 * It is false: two guests can both be counted before either is ushered, and
 * then both are turned away.
 */
export class Theatre extends Domain.Model("Theatre", {
  aggregates: [Guest],
  views: [Doors],
  policies: [Usher],
  invariants: {
    NoGuestIsLeftWaiting: (theatre) => theatre.Guest.every((guest) => guest.state.is !== "waiting"),
    NoHallSeatsTwo: (theatre) =>
      theatre.Doors.every(
        (door) =>
          theatre.Guest.filter(
            (guest) => guest.state.hall === door.id && guest.state.is === "seated",
          ).length <= 1,
      ),
    AHallThatHadGuestsSeatedOne: (theatre) =>
      theatre.Doors.every((door) =>
        theatre.Guest.some((guest) => guest.state.hall === door.id && guest.state.is === "seated"),
      ),
  },
}) {}

export class TheatreApi extends Domain.Api("TheatreApi", {
  model: Theatre,
  commands: ["Arrive"],
  views: [],
  streams: [],
  queries: [],
}) {}

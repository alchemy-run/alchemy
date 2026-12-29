import * as Domain from "@alchemy.run/domain";
import * as Schema from "effect/Schema";

const Turns = Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 5 }));

export class Hung extends Domain.Event("Hung", {}) {}
export class LetOut extends Domain.Event("LetOut", { turns: Turns }) {}
export class TakenIn extends Domain.Event("TakenIn", { turns: Turns }) {}
export class TooFar extends Domain.Rejection("TooFar", {}) {}

const input = { id: Schema.String, turns: Turns };
export class Hang extends Domain.Command("Hang", {
  input: { id: Schema.String },
  events: [Hung],
}) {}
export class LetOutBy extends Domain.Command("LetOutBy", { input, events: [LetOut] }) {}
export class TakeInBy extends Domain.Command("TakeInBy", {
  input,
  events: [TakenIn],
  rejects: [TooFar],
}) {}

/** An awning, never taken in further than it was let out. */
export class Awning extends Domain.Aggregate("Awning", {
  id: Schema.String,
  state: Schema.Struct({ out: Schema.Int }),
  initial: { out: 0 },
  commands: [Hang, LetOutBy, TakeInBy],
  keyOf: (command) => command.id,
  invariants: { NeverPastIn: (awning) => awning.out >= 0 },
  decide: {
    Hang: () => [new Hung({})],
    LetOutBy: (_, { turns }) => [new LetOut({ turns })],
    TakeInBy: (awning, { turns }) => (turns > awning.out ? new TooFar() : [new TakenIn({ turns })]),
  },
  evolve: {
    Hung: (awning) => awning,
    LetOut: (awning, { turns }) => ({ out: awning.out + turns }),
    TakenIn: (awning, { turns }) => ({ out: awning.out - turns }),
  },
}) {}

/** How far each is out. It is told nothing of one that is hung, and its schema is so by the awning's rule. */
export class Shade extends Domain.View("Shade", {
  from: [Awning],
  key: Awning,
  state: Schema.Struct({ out: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)) }),
  initial: { out: 0 },
  evolve: {
    LetOut: (shade, { turns }) => ({ out: shade.out + turns }),
    TakenIn: (shade, { turns }) => ({ out: shade.out - turns }),
  },
}) {}

/** How often each was turned: told of everything. */
export class Wear extends Domain.View("Wear", {
  from: [Awning],
  key: Awning,
  state: Schema.Struct({ times: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)) }),
  initial: { times: 0 },
  evolve: {
    Hung: (wear) => wear,
    LetOut: (wear) => ({ times: wear.times + 1 }),
    TakenIn: (wear) => ({ times: wear.times + 1 }),
  },
}) {}

/** Every awning's turns under one key. It is told nothing of one that is hung. */
export class Street extends Domain.View("Street", {
  from: [Awning],
  key: Schema.String,
  keyOf: { Awning: () => "all" },
  state: Schema.Struct({ times: Schema.Int }),
  initial: { times: 0 },
  evolve: {
    LetOut: (street) => ({ times: street.times + 1 }),
    TakenIn: (street) => ({ times: street.times + 1 }),
  },
}) {}

/** What is left to let out of five turns, by a schema that says there is always some. Nothing makes it so. */
export class Left extends Domain.View("Left", {
  from: [Awning],
  key: Awning,
  state: Schema.Struct({ turns: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)) }),
  initial: { turns: 5 },
  evolve: {
    LetOut: (left, { turns }) => ({ turns: left.turns - turns }),
    TakenIn: (left, { turns }) => ({ turns: left.turns + turns }),
  },
}) {}

/**
 * Awnings, and what is read of them. A view has no row for an awning until it is told of
 * one, and what it holds is what its code makes, whatever its schema says.
 */
export class Awnings extends Domain.Model("Awnings", {
  aggregates: [Awning],
  views: [Shade, Wear, Street, Left],
  invariants: {
    /** False of an awning that is only hung. */
    EveryAwningHasAShade: (m) =>
      m.Awning.every((awning) => m.Shade.some((shade) => shade.id === awning.id)),
    EveryAwningHasWear: (m) =>
      m.Awning.every((awning) => m.Wear.some((wear) => wear.id === awning.id)),
    /** False of an awning that is only hung. */
    AnAwningMeansAStreet: (m) =>
      m.Awning.length === 0 || m.Street.some((street) => street.id === "all"),
    AShadeIsAsFarOut: (m) =>
      m.Shade.every((shade) =>
        m.Awning.every((awning) => awning.id !== shade.id || awning.state.out === shade.state.out),
      ),
    NoShadeIsPastIn: (m) => m.Shade.every((shade) => shade.state.out >= 0),
    NoWearIsBelowNothing: (m) => m.Wear.every((wear) => wear.state.times >= 0),
    /** False once an awning is let out by eleven turns. */
    NeverSixTooMany: (m) => m.Left.every((left) => left.state.turns >= -5),
  },
}) {}

export class AwningsApi extends Domain.Api("AwningsApi", {
  model: Awnings,
  commands: ["Hang", "LetOutBy", "TakeInBy"],
  views: [],
  streams: [],
  queries: [],
}) {}

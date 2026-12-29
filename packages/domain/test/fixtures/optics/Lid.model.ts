import * as Domain from "@alchemy.run/domain";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

export const LidState = Schema.Struct({
  // When it was opened, where it is open.
  opened: Schema.Option(Schema.Int),
  turns: Schema.Int,
});

export class Opened extends Domain.Event("Opened", { at: Schema.Int }) {}

export class Shut extends Domain.Event("Shut", {}) {}

export class Stuck extends Domain.Rejection("Stuck", {}) {}

const moment = Schema.Int.check(Schema.isGreaterThan(0), Schema.isLessThanOrEqualTo(1000));

export class Open extends Domain.Command("Open", {
  input: { id: Schema.String, at: moment },
  events: [Opened],
  rejects: [Stuck],
}) {}

export class Close extends Domain.Command("Close", {
  input: { id: Schema.String },
  events: [Shut],
  rejects: [Stuck],
}) {}

export class Force extends Domain.Command("Force", {
  input: {
    id: Schema.String,
    at: Schema.Int.check(Schema.isGreaterThanOrEqualTo(-1000), Schema.isLessThanOrEqualTo(1000)),
  },
  events: [Opened],
}) {}

const invariants = {
  // An open lid was opened at some moment after the first.
  OpenedAtAMoment: (state: typeof LidState.Type) =>
    Option.isNone(state.opened) || Option.getOrElse(state.opened, () => 0) > 0,
  TurnsNeverNegative: (state: typeof LidState.Type) => state.turns >= 0,
};

const evolve = {
  Opened: (state: typeof LidState.Type, event: Opened) => ({
    opened: Option.some(event.at),
    turns: state.turns + 1,
  }),
  Shut: (state: typeof LidState.Type) => ({ ...state, opened: Option.none() }),
};

/** A lid that is open or shut. Force opens it at any moment, even one before the first. */
export class Lid extends Domain.Aggregate("Lid", {
  id: Schema.String,
  state: LidState,
  initial: { opened: Option.none(), turns: 0 },
  invariants,
  commands: [Open, Close, Force],
  keyOf: (cmd) => cmd.id,
  decide: {
    Open: (state, cmd) =>
      Option.isSome(state.opened) ? new Stuck({}) : [new Opened({ at: cmd.at })],
    Close: (state) => (Option.isNone(state.opened) ? new Stuck({}) : [new Shut({})]),
    Force: (_, cmd) => [new Opened({ at: cmd.at })],
  },
  evolve,
}) {}

/** The same lid, never forced: every rule holds of every state. */
export class TidyLid extends Domain.Aggregate("TidyLid", {
  id: Schema.String,
  state: LidState,
  initial: { opened: Option.none(), turns: 0 },
  invariants,
  commands: [Open, Close],
  keyOf: (cmd) => cmd.id,
  decide: {
    Open: (state, cmd) =>
      Option.isSome(state.opened) ? new Stuck({}) : [new Opened({ at: cmd.at })],
    Close: (state) => (Option.isNone(state.opened) ? new Stuck({}) : [new Shut({})]),
  },
  evolve,
}) {}

export class Lids extends Domain.Model("Lids", { aggregates: [Lid] }) {}

export class LidsApi extends Domain.Api("LidsApi", {
  model: Lids,
  commands: ["Open", "Close", "Force"],
  views: [],
  streams: [],
  queries: [],
}) {}

export class TidyLids extends Domain.Model("TidyLids", { aggregates: [TidyLid] }) {}

export class TidyLidsApi extends Domain.Api("TidyLidsApi", {
  model: TidyLids,
  commands: ["Open", "Close"],
  views: [],
  streams: [],
  queries: [],
}) {}

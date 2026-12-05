// A purse that gives whatever is asked of it. Written first by bench/corpus/gen.ts, seed 24.
import * as Domain from "@alchemy.run/domain";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";

const Amount = Schema.Int.check(Schema.isGreaterThan(0));
const total = (amounts: ReadonlyArray<number>) => amounts.reduce((sum, amount) => sum + amount, 0);

export class PurseOpened extends Domain.Event("PurseOpened", { amount: Amount }) {}
export class PurseFilled extends Domain.Event("PurseFilled", { amount: Amount }) {}
export class PurseDrawn extends Domain.Event("PurseDrawn", { amount: Amount }) {}
export class PurseRefused extends Domain.Rejection("PurseRefused", {}) {}

export class OpenPurse extends Domain.Command("OpenPurse", {
  input: { id: Schema.String, amount: Amount },
  events: [PurseOpened],
  rejects: [PurseRefused],
}) {}
export class FillPurse extends Domain.Command("FillPurse", {
  input: { id: Schema.String, amount: Amount },
  events: [PurseFilled],
  rejects: [PurseRefused],
}) {}
export class DrawPurse extends Domain.Command("DrawPurse", {
  input: { id: Schema.String, amount: Amount },
  events: [PurseDrawn],
  rejects: [PurseRefused],
}) {}

export class Purse extends Domain.Aggregate("Purse", {
  id: Schema.String,
  state: Schema.Union([
    Schema.TaggedStruct("New", {}),
    Schema.TaggedStruct("Open", { held: Schema.Int }),
  ]),
  initial: { _tag: "New" },
  commands: [OpenPurse, FillPurse, DrawPurse],
  keyOf: (cmd) => cmd.id,
  decide: {
    OpenPurse: (state, command) =>
      state._tag === "New" ? [new PurseOpened({ amount: command.amount })] : new PurseRefused(),
    FillPurse: (state, command) =>
      state._tag === "Open" && state.held + command.amount <= 100
        ? [new PurseFilled({ amount: command.amount })]
        : new PurseRefused(),
    DrawPurse: (state, command) =>
      state._tag === "Open" ? [new PurseDrawn({ amount: command.amount })] : new PurseRefused(),
  },
  evolve: {
    PurseOpened: (_, event) => ({ _tag: "Open" as const, held: event.amount }),
    PurseFilled: (state, event) =>
      state._tag === "Open" ? { ...state, held: state.held + event.amount } : state,
    PurseDrawn: (state, event) =>
      state._tag === "Open" ? { ...state, held: state.held - event.amount } : state,
  },
}) {}

export class Sieve extends Domain.Model("Sieve", {
  aggregates: [Purse],
  invariants: {
    PurseNeverOverdrawn: (m) =>
      m.Purse.every((each) => each.state._tag === "New" || each.state.held >= 0),
    PurseUnderItsCap: (m) =>
      m.Purse.every((each) => each.state._tag !== "Open" || each.state.held <= 100),
    PurseHoldsWhatCameIn: (m) =>
      total(m.Purse.map((each) => (each.state._tag === "New" ? 0 : each.state.held))) ===
      total(
        m.Purse.flatMap((each) =>
          each.events.flatMap((event) => (event._tag === "PurseOpened" ? [event.amount] : [])),
        ),
      ) +
        total(
          m.Purse.flatMap((each) =>
            each.events.flatMap((event) => (event._tag === "PurseFilled" ? [event.amount] : [])),
          ),
        ) -
        total(
          m.Purse.flatMap((each) =>
            each.events.flatMap((event) => (event._tag === "PurseDrawn" ? [event.amount] : [])),
          ),
        ),
    PurseDrawsNoMoreThanFills: (m) =>
      total(
        m.Purse.flatMap((each) =>
          each.events.flatMap((event) => (event._tag === "PurseDrawn" ? [event.amount] : [])),
        ),
      ) <=
      total(
        m.Purse.flatMap((each) =>
          each.events.flatMap((event) => (event._tag === "PurseOpened" ? [event.amount] : [])),
        ),
      ) +
        total(
          m.Purse.flatMap((each) =>
            each.events.flatMap((event) => (event._tag === "PurseFilled" ? [event.amount] : [])),
          ),
        ),
  },
}) {}

export class SieveApi extends Domain.Api("SieveApi", {
  model: Sieve,
  commands: ["OpenPurse", "FillPurse", "DrawPurse"],
  views: [],
  streams: [],
  queries: [],
}) {}

export const Live = undefined;

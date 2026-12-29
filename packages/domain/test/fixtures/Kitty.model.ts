// A purse that gives only what it holds. Written first by bench/corpus/gen.ts, seed 12.
import * as Domain from "@alchemy.run/domain";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";

const Amount = Schema.Int.check(Schema.isGreaterThan(0));
const total = (amounts: ReadonlyArray<number>) => amounts.reduce((sum, amount) => sum + amount, 0);

export class PurseOpened extends Domain.Event("PurseOpened", { amount: Amount }) {}
export class PurseFilled extends Domain.Event("PurseFilled", { amount: Amount }) {}
export class PurseDrawn extends Domain.Event("PurseDrawn", { amount: Amount }) {}
export class PurseClosed extends Domain.Event("PurseClosed", {}) {}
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
export class ClosePurse extends Domain.Command("ClosePurse", {
  input: { id: Schema.String },
  events: [PurseClosed],
  rejects: [PurseRefused],
}) {}

export class Purse extends Domain.Aggregate("Purse", {
  id: Schema.String,
  state: Schema.Union([
    Schema.TaggedStruct("New", {}),
    Schema.TaggedStruct("Open", { held: Schema.Int }),
    Schema.TaggedStruct("Closed", { held: Schema.Int }),
  ]),
  initial: { _tag: "New" },
  commands: [OpenPurse, FillPurse, DrawPurse, ClosePurse],
  keyOf: (cmd) => cmd.id,
  decide: {
    OpenPurse: (state, command) =>
      state._tag === "New" ? [new PurseOpened({ amount: command.amount })] : new PurseRefused(),
    FillPurse: (state, command) =>
      state._tag === "Open" ? [new PurseFilled({ amount: command.amount })] : new PurseRefused(),
    DrawPurse: (state, command) =>
      state._tag === "Open" && command.amount <= state.held
        ? [new PurseDrawn({ amount: command.amount })]
        : new PurseRefused(),
    ClosePurse: (state) =>
      state._tag === "Open" && state.held === 0 ? [new PurseClosed({})] : new PurseRefused(),
  },
  evolve: {
    PurseOpened: (_, event) => ({ _tag: "Open" as const, held: event.amount }),
    PurseFilled: (state, event) =>
      state._tag === "Open" ? { ...state, held: state.held + event.amount } : state,
    PurseDrawn: (state, event) =>
      state._tag === "Open" ? { ...state, held: state.held - event.amount } : state,
    PurseClosed: (state) =>
      state._tag === "Open" ? { _tag: "Closed" as const, held: state.held } : state,
  },
}) {}

export class Kitty extends Domain.Model("Kitty", {
  aggregates: [Purse],
  invariants: {
    PurseNeverOverdrawn: (m) =>
      m.Purse.every((each) => each.state._tag === "New" || each.state.held >= 0),
    PurseClosedEmpty: (m) =>
      m.Purse.every((each) => each.state._tag !== "Closed" || each.state.held === 0),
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
    PurseClosedCount: (m) =>
      m.Purse.filter((each) => each.state._tag === "Closed").length ===
      m.Purse.flatMap((each) => each.events).filter((event) => event._tag === "PurseClosed").length,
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

export class KittyApi extends Domain.Api("KittyApi", {
  model: Kitty,
  commands: ["OpenPurse", "FillPurse", "DrawPurse", "ClosePurse"],
  views: [],
  streams: [],
  queries: [],
}) {}

export const Live = undefined;

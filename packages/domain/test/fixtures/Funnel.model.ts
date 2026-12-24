// Two stores, and a policy that puts into one what is drawn from the other. Written first by bench/corpus/gen.ts, seed 40.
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
      state._tag === "Open" ? [new PurseFilled({ amount: command.amount })] : new PurseRefused(),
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

export class CrateOpened extends Domain.Event("CrateOpened", { amount: Amount }) {}
export class CrateFilled extends Domain.Event("CrateFilled", { amount: Amount }) {}
export class CrateDrawn extends Domain.Event("CrateDrawn", { amount: Amount }) {}
export class CrateClosed extends Domain.Event("CrateClosed", {}) {}
export class CrateRefused extends Domain.Rejection("CrateRefused", {}) {}

export class OpenCrate extends Domain.Command("OpenCrate", {
  input: { id: Schema.String, amount: Amount },
  events: [CrateOpened],
  rejects: [CrateRefused],
}) {}
export class FillCrate extends Domain.Command("FillCrate", {
  input: { id: Schema.String, amount: Amount },
  events: [CrateFilled],
  rejects: [CrateRefused],
}) {}
export class DrawCrate extends Domain.Command("DrawCrate", {
  input: { id: Schema.String, amount: Amount },
  events: [CrateDrawn],
  rejects: [CrateRefused],
}) {}
export class CloseCrate extends Domain.Command("CloseCrate", {
  input: { id: Schema.String },
  events: [CrateClosed],
  rejects: [CrateRefused],
}) {}

export class Crate extends Domain.Aggregate("Crate", {
  id: Schema.String,
  state: Schema.Union([
    Schema.TaggedStruct("New", {}),
    Schema.TaggedStruct("Open", { held: Schema.Int }),
    Schema.TaggedStruct("Closed", { held: Schema.Int }),
  ]),
  initial: { _tag: "New" },
  commands: [OpenCrate, FillCrate, DrawCrate, CloseCrate],
  keyOf: (cmd) => cmd.id,
  decide: {
    OpenCrate: (state, command) =>
      state._tag === "New" ? [new CrateOpened({ amount: command.amount })] : new CrateRefused(),
    FillCrate: (state, command) =>
      state._tag === "Open" ? [new CrateFilled({ amount: command.amount })] : new CrateRefused(),
    DrawCrate: (state, command) =>
      state._tag === "Open" && command.amount <= state.held
        ? [new CrateDrawn({ amount: command.amount })]
        : new CrateRefused(),
    CloseCrate: (state) => (state._tag === "Open" ? [new CrateClosed({})] : new CrateRefused()),
  },
  evolve: {
    CrateOpened: (_, event) => ({ _tag: "Open" as const, held: event.amount }),
    CrateFilled: (state, event) =>
      state._tag === "Open" ? { ...state, held: state.held + event.amount } : state,
    CrateDrawn: (state, event) =>
      state._tag === "Open" ? { ...state, held: state.held - event.amount } : state,
    CrateClosed: (state) =>
      state._tag === "Open" ? { _tag: "Closed" as const, held: state.held } : state,
  },
}) {}

/** Whenever a Purse is drawn from, what was drawn is put into a Crate. */
export class PurseToCrate extends Domain.Policy("PurseToCrate", {
  from: Purse,
  on: [PurseDrawn],
}) {}

export const PurseToCrateLive = PurseToCrate.toLayer(
  Effect.gen(function* () {
    const stores = yield* Crate;
    return Effect.fn(function* ({ event }) {
      yield* stores
        .send(new FillCrate({ id: "house", amount: event.amount }))
        .pipe(Effect.catchTag("CrateRefused", () => Effect.void));
    });
  }),
);

export class Funnel extends Domain.Model("Funnel", {
  aggregates: [Purse, Crate],
  policies: [PurseToCrate],
  invariants: {
    PurseNeverOverdrawn: (m) =>
      m.Purse.every((each) => each.state._tag === "New" || each.state.held >= 0),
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
    CrateNeverOverdrawn: (m) =>
      m.Crate.every((each) => each.state._tag === "New" || each.state.held >= 0),
    CrateClosedEmpty: (m) =>
      m.Crate.every((each) => each.state._tag !== "Closed" || each.state.held === 0),
    CrateHoldsWhatCameIn: (m) =>
      total(m.Crate.map((each) => (each.state._tag === "New" ? 0 : each.state.held))) ===
      total(
        m.Crate.flatMap((each) =>
          each.events.flatMap((event) => (event._tag === "CrateOpened" ? [event.amount] : [])),
        ),
      ) +
        total(
          m.Crate.flatMap((each) =>
            each.events.flatMap((event) => (event._tag === "CrateFilled" ? [event.amount] : [])),
          ),
        ) -
        total(
          m.Crate.flatMap((each) =>
            each.events.flatMap((event) => (event._tag === "CrateDrawn" ? [event.amount] : [])),
          ),
        ),
    CrateClosedCount: (m) =>
      m.Crate.filter((each) => each.state._tag === "Closed").length ===
      m.Crate.flatMap((each) => each.events).filter((event) => event._tag === "CrateClosed").length,
    CrateDrawsNoMoreThanFills: (m) =>
      total(
        m.Crate.flatMap((each) =>
          each.events.flatMap((event) => (event._tag === "CrateDrawn" ? [event.amount] : [])),
        ),
      ) <=
      total(
        m.Crate.flatMap((each) =>
          each.events.flatMap((event) => (event._tag === "CrateOpened" ? [event.amount] : [])),
        ),
      ) +
        total(
          m.Crate.flatMap((each) =>
            each.events.flatMap((event) => (event._tag === "CrateFilled" ? [event.amount] : [])),
          ),
        ),
    CrateFilledNoMoreThanPurseDrawn: (m) =>
      total(
        m.Crate.flatMap((each) =>
          each.events.flatMap((event) => (event._tag === "CrateFilled" ? [event.amount] : [])),
        ),
      ) <=
      total(
        m.Purse.flatMap((each) =>
          each.events.flatMap((event) => (event._tag === "PurseDrawn" ? [event.amount] : [])),
        ),
      ),
  },
}) {}

export class FunnelApi extends Domain.Api("FunnelApi", {
  model: Funnel,
  commands: ["OpenPurse", "FillPurse", "DrawPurse", "OpenCrate", "DrawCrate", "CloseCrate"],
  views: [],
  streams: [],
  queries: [],
}) {}

export const Live = Layer.mergeAll(PurseToCrateLive);

// What the slips paid is what the tills gave out: true of no one command, and only once a
// saga has finished what a command began.
import * as Domain from "@alchemy.run/domain";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import { Activity } from "effect/workflow";

const Amount = Schema.Int.check(Schema.isGreaterThan(0));
const total = (amounts: ReadonlyArray<number>) => amounts.reduce((sum, amount) => sum + amount, 0);

export class TillFunded extends Domain.Event("TillFunded", { amount: Amount }) {}
export class TillDrawn extends Domain.Event("TillDrawn", { amount: Amount }) {}
export class TillShort extends Domain.Rejection("TillShort", {}) {}

export class FundTill extends Domain.Command("FundTill", {
  input: { id: Schema.String, amount: Amount },
  events: [TillFunded],
  rejects: [],
}) {}
export class DrawTill extends Domain.Command("DrawTill", {
  input: { id: Schema.String, amount: Amount },
  events: [TillDrawn],
  rejects: [TillShort],
}) {}

/** A till that gives out what it holds and no more. */
export class Till extends Domain.Aggregate("Till", {
  id: Schema.String,
  state: Schema.Struct({ held: Schema.Int }),
  initial: { held: 0 },
  commands: [FundTill, DrawTill],
  keyOf: (cmd) => cmd.id,
  decide: {
    FundTill: (_, cmd) => [new TillFunded({ amount: cmd.amount })],
    DrawTill: (till, cmd) =>
      cmd.amount <= till.held ? [new TillDrawn({ amount: cmd.amount })] : new TillShort(),
  },
  evolve: {
    TillFunded: (till, event) => ({ held: till.held + event.amount }),
    TillDrawn: (till, event) => ({ held: till.held - event.amount }),
  },
}) {}

export class SlipAsked extends Domain.Event("SlipAsked", { from: Schema.String, amount: Amount }) {}
export class SlipRaised extends Domain.Event("SlipRaised", { amount: Amount }) {}
export class SlipPaid extends Domain.Event("SlipPaid", {}) {}
export class SlipVoided extends Domain.Event("SlipVoided", {}) {}
export class SlipRefused extends Domain.Rejection("SlipRefused", {}) {}

export class AskSlip extends Domain.Command("AskSlip", {
  input: { id: Schema.String, from: Schema.String, amount: Amount },
  events: [SlipAsked],
  rejects: [SlipRefused],
}) {}
export class RaiseSlip extends Domain.Command("RaiseSlip", {
  input: { id: Schema.String, amount: Amount },
  events: [SlipRaised],
  rejects: [SlipRefused],
}) {}
export class PaySlip extends Domain.Command("PaySlip", {
  input: { id: Schema.String },
  events: [SlipPaid],
  rejects: [SlipRefused],
}) {}
export class VoidSlip extends Domain.Command("VoidSlip", {
  input: { id: Schema.String },
  events: [SlipVoided],
  rejects: [SlipRefused],
}) {}

/** Something asked of a till, until it is paid or voided. What it asks can be raised meanwhile. */
export class Slip extends Domain.Aggregate("Slip", {
  id: Schema.String,
  state: Schema.Union([
    Schema.TaggedStruct("New", {}),
    Schema.TaggedStruct("Asked", { from: Schema.String, amount: Schema.Int }),
    Schema.TaggedStruct("Paid", { amount: Schema.Int }),
    Schema.TaggedStruct("Void", {}),
  ]),
  initial: { _tag: "New" },
  commands: [AskSlip, RaiseSlip, PaySlip, VoidSlip],
  keyOf: (cmd) => cmd.id,
  decide: {
    AskSlip: (slip, cmd) =>
      slip._tag === "New"
        ? [new SlipAsked({ from: cmd.from, amount: cmd.amount })]
        : new SlipRefused(),
    RaiseSlip: (slip, cmd) =>
      slip._tag === "Asked" ? [new SlipRaised({ amount: cmd.amount })] : new SlipRefused(),
    PaySlip: (slip) => (slip._tag === "Asked" ? [new SlipPaid({})] : new SlipRefused()),
    VoidSlip: (slip) => (slip._tag === "Asked" ? [new SlipVoided({})] : new SlipRefused()),
  },
  evolve: {
    SlipAsked: (_, event) => ({ _tag: "Asked" as const, from: event.from, amount: event.amount }),
    SlipRaised: (slip, event) =>
      slip._tag === "Asked" ? { ...slip, amount: slip.amount + event.amount } : slip,
    SlipPaid: (slip) =>
      slip._tag === "Asked" ? { _tag: "Paid" as const, amount: slip.amount } : slip,
    SlipVoided: () => ({ _tag: "Void" as const }),
  },
}) {}

/** Runs one slip: draws what it asked for, and pays it or voids it. */
export class SlipRun extends Domain.Saga("SlipRun", {
  key: Schema.String,
  input: { slip: Schema.String, from: Schema.String, amount: Amount },
}) {}

export const SlipRunLive = SlipRun.toLayer(
  Effect.gen(function* () {
    const tills = yield* Till;
    const slips = yield* Slip;
    return Effect.fn(function* ({ slip, from, amount }) {
      const drew = yield* Activity.make({
        name: "draw",
        success: Schema.Boolean,
        execute: tills.send(new DrawTill({ id: from, amount })).pipe(
          Effect.map(() => true),
          Effect.catchTag("TillShort", () => Effect.succeed(false)),
        ),
      });
      yield* Activity.make({
        name: "record",
        execute: (drew
          ? slips.send(new PaySlip({ id: slip }))
          : slips.send(new VoidSlip({ id: slip }))
        ).pipe(
          Effect.asVoid,
          Effect.catchTag("SlipRefused", () => Effect.void),
        ),
      });
    });
  }),
);

export class SlipRunner extends Domain.Policy("SlipRunner", { from: Slip, on: [SlipAsked] }) {}

export const SlipRunnerLive = SlipRunner.toLayer(
  Effect.gen(function* () {
    const runs = yield* SlipRun;
    return Effect.fn(function* ({ source, event }) {
      yield* runs.start(source, { slip: source.id, from: event.from, amount: event.amount });
    });
  }),
);

export class Slips extends Domain.Model("Slips", {
  aggregates: [Till, Slip],
  policies: [SlipRunner],
  sagas: [SlipRun],
  invariants: {
    PaidIsWhatWasDrawn: (m) =>
      total(m.Slip.map((each) => (each.state._tag === "Paid" ? each.state.amount : 0))) ===
      total(
        m.Till.flatMap((each) =>
          each.events.flatMap((event) => (event._tag === "TillDrawn" ? [event.amount] : [])),
        ),
      ),
  },
}) {}

/** Callers fund tills and ask slips: nothing but its run touches a slip once it is asked. */
export class SlipsApi extends Domain.Api("SlipsApi", {
  model: Slips,
  commands: ["FundTill", "AskSlip"],
  views: [],
  streams: [],
  queries: [],
}) {}

/** Callers can also raise what a slip asks, between the draw and the payment. */
export class RaisingApi extends Domain.Api("RaisingApi", {
  model: Slips,
  commands: ["FundTill", "AskSlip", "RaiseSlip"],
  views: [],
  streams: [],
  queries: [],
}) {}

export const Live = Layer.mergeAll(SlipRunLive, SlipRunnerLive);

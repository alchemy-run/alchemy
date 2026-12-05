import * as Domain from "@alchemy.run/domain";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Schema from "effect/Schema";
import { Activity, DurableDeferred, Workflow } from "effect/workflow";

const Sum = Schema.Int.check(Schema.isGreaterThan(0));

export class PocketOpened extends Domain.Event("PocketOpened", {}) {}
export class PocketFilled extends Domain.Event("PocketFilled", { amount: Sum }) {}
export class PocketShut extends Domain.Event("PocketShut", {}) {}
export class Drawn extends Domain.Event("Drawn", { amount: Sum }) {}
export class Paid extends Domain.Event("Paid", { amount: Sum }) {}
export class PaidBack extends Domain.Event("PaidBack", { amount: Sum }) {}
export class Stranded extends Domain.Event("Stranded", { amount: Sum }) {}
export class NoPocket extends Domain.Rejection("NoPocket", {}) {}
export class TooLittle extends Domain.Rejection("TooLittle", {}) {}

export class OpenPocket extends Domain.Command("OpenPocket", {
  input: { id: Schema.String },
  events: [PocketOpened],
  rejects: [NoPocket],
}) {}
export class FillPocket extends Domain.Command("FillPocket", {
  input: { id: Schema.String, amount: Sum },
  events: [PocketFilled],
  rejects: [NoPocket],
}) {}
export class ShutPocket extends Domain.Command("ShutPocket", {
  input: { id: Schema.String },
  events: [PocketShut],
  rejects: [NoPocket],
}) {}
export class Draw extends Domain.Command("Draw", {
  input: { id: Schema.String, amount: Sum },
  events: [Drawn],
  rejects: [NoPocket, TooLittle],
}) {}
export class Pay extends Domain.Command("Pay", {
  input: { id: Schema.String, amount: Sum },
  events: [Paid],
  rejects: [NoPocket],
}) {}
/** Reports money that already left, so it never rejects: a pocket that is shut strands it. */
export class PayBack extends Domain.Command("PayBack", {
  input: { id: Schema.String, amount: Sum },
  events: [PaidBack, Stranded],
}) {}

/** A pocket of money: what a remittance draws from and pays into. */
export class Pocket extends Domain.Aggregate("Pocket", {
  id: Schema.String,
  state: Schema.Union([
    Schema.TaggedStruct("None", {}),
    Schema.TaggedStruct("Open", { held: Schema.Int }),
    Schema.TaggedStruct("Shut", {}),
  ]),
  initial: { _tag: "None" },
  commands: [OpenPocket, FillPocket, ShutPocket, Draw, Pay, PayBack],
  keyOf: (cmd) => cmd.id,
  decide: {
    OpenPocket: (pocket) => (pocket._tag === "None" ? [new PocketOpened({})] : new NoPocket()),
    FillPocket: (pocket, cmd) =>
      pocket._tag === "Open" ? [new PocketFilled({ amount: cmd.amount })] : new NoPocket(),
    ShutPocket: (pocket) => (pocket._tag === "Open" ? [new PocketShut({})] : new NoPocket()),
    Draw: (pocket, cmd) =>
      pocket._tag !== "Open"
        ? new NoPocket()
        : cmd.amount > pocket.held
          ? new TooLittle()
          : [new Drawn({ amount: cmd.amount })],
    Pay: (pocket, cmd) =>
      pocket._tag === "Open" ? [new Paid({ amount: cmd.amount })] : new NoPocket(),
    PayBack: (pocket, cmd) =>
      pocket._tag === "Open"
        ? [new PaidBack({ amount: cmd.amount })]
        : [new Stranded({ amount: cmd.amount })],
  },
  evolve: {
    PocketOpened: () => ({ _tag: "Open" as const, held: 0 }),
    PocketFilled: (pocket, event) =>
      pocket._tag === "Open" ? { _tag: "Open" as const, held: pocket.held + event.amount } : pocket,
    PocketShut: () => ({ _tag: "Shut" as const }),
    Drawn: (pocket, event) =>
      pocket._tag === "Open" ? { _tag: "Open" as const, held: pocket.held - event.amount } : pocket,
    Paid: (pocket, event) =>
      pocket._tag === "Open" ? { _tag: "Open" as const, held: pocket.held + event.amount } : pocket,
    PaidBack: (pocket, event) =>
      pocket._tag === "Open" ? { _tag: "Open" as const, held: pocket.held + event.amount } : pocket,
    Stranded: (pocket) => pocket,
  },
}) {}

const Terms = { from: Schema.String, to: Schema.String, amount: Sum };

export class RemittanceAsked extends Domain.Event("RemittanceAsked", {
  ...Terms,
  hold: Schema.Boolean,
}) {}
export class RemittanceReleased extends Domain.Event("RemittanceReleased", {}) {}
export class RemittanceSettled extends Domain.Event("RemittanceSettled", {}) {}
export class RemittanceFailed extends Domain.Event("RemittanceFailed", {}) {}
export class RemittanceReopened extends Domain.Event("RemittanceReopened", {}) {}
export class RemittanceRushed extends Domain.Event("RemittanceRushed", {}) {}
export class NotNew extends Domain.Rejection("NotNew", {}) {}
export class NotHeld extends Domain.Rejection("NotHeld", {}) {}

export class AskRemittance extends Domain.Command("AskRemittance", {
  input: { id: Schema.String, ...Terms, hold: Schema.Boolean },
  events: [RemittanceAsked],
  rejects: [NotNew],
}) {}
export class ReleaseRemittance extends Domain.Command("ReleaseRemittance", {
  input: { id: Schema.String },
  events: [RemittanceReleased],
  rejects: [NotHeld],
}) {}
export class LapseRemittance extends Domain.Command("LapseRemittance", {
  input: { id: Schema.String },
  events: [RemittanceFailed],
}) {}
export class SettleRemittance extends Domain.Command("SettleRemittance", {
  input: { id: Schema.String },
  events: [RemittanceSettled],
}) {}
export class FailRemittance extends Domain.Command("FailRemittance", {
  input: { id: Schema.String },
  events: [RemittanceFailed],
}) {}

/** Sets a settled remittance moving again. No model's own Layers send it. */
export class ReopenRemittance extends Domain.Command("ReopenRemittance", {
  input: { id: Schema.String },
  events: [RemittanceReopened],
}) {}
/** Sets a held remittance moving, and tells its run nothing. No model's own Layers send it. */
export class RushRemittance extends Domain.Command("RushRemittance", {
  input: { id: Schema.String },
  events: [RemittanceRushed],
}) {}

/** Money asked to be moved between two pockets: held until released, then moving, then ended. */
export class Remittance extends Domain.Aggregate("Remittance", {
  id: Schema.String,
  state: Schema.Union([
    Schema.TaggedStruct("New", {}),
    Schema.TaggedStruct("Held", {}),
    Schema.TaggedStruct("Moving", {}),
    Schema.TaggedStruct("Settled", {}),
    Schema.TaggedStruct("Failed", {}),
  ]),
  initial: { _tag: "New" },
  commands: [
    AskRemittance,
    ReleaseRemittance,
    LapseRemittance,
    SettleRemittance,
    FailRemittance,
    ReopenRemittance,
    RushRemittance,
  ],
  keyOf: (cmd) => cmd.id,
  decide: {
    AskRemittance: (one, cmd) =>
      one._tag === "New"
        ? [
            new RemittanceAsked({
              from: cmd.from,
              to: cmd.to,
              amount: cmd.amount,
              hold: cmd.hold,
            }),
          ]
        : new NotNew(),
    ReleaseRemittance: (one) =>
      one._tag === "Held" ? [new RemittanceReleased({})] : new NotHeld(),
    LapseRemittance: (one) => (one._tag === "Held" ? [new RemittanceFailed({})] : []),
    SettleRemittance: (one) => (one._tag === "Moving" ? [new RemittanceSettled({})] : []),
    FailRemittance: (one) => (one._tag === "Moving" ? [new RemittanceFailed({})] : []),
    ReopenRemittance: (one) => (one._tag === "Settled" ? [new RemittanceReopened({})] : []),
    RushRemittance: (one) => (one._tag === "Held" ? [new RemittanceRushed({})] : []),
  },
  evolve: {
    RemittanceAsked: (_, event) => ({ _tag: event.hold ? ("Held" as const) : ("Moving" as const) }),
    RemittanceReleased: () => ({ _tag: "Moving" as const }),
    RemittanceSettled: () => ({ _tag: "Settled" as const }),
    RemittanceFailed: () => ({ _tag: "Failed" as const }),
    RemittanceReopened: () => ({ _tag: "Moving" as const }),
    RemittanceRushed: () => ({ _tag: "Moving" as const }),
  },
}) {}

/** How a held remittance's wait ended: it was released, or it lapsed. */
export const Go = DurableDeferred.make("go", { success: Schema.Literals(["go", "lapsed"]) });

/**
 * Moves the money: waits where the remittance is held, draws, pays, and pays back what it
 * drew if the pay is refused. It records how it ended on the remittance either way.
 */
export class Carry extends Domain.Saga("Carry", {
  key: Schema.String,
  input: { ...Terms, hold: Schema.Boolean },
  rejects: [NoPocket, TooLittle],
}) {}

export const CarryLive = Carry.toLayer(
  Effect.gen(function* () {
    const pockets = yield* Pocket;
    const remittances = yield* Remittance;
    return Effect.fn(function* ({ key, from, to, amount, hold }) {
      yield* Workflow.addFinalizer((exit) =>
        Exit.isSuccess(exit)
          ? Effect.void
          : Activity.make({
              name: "fail",
              execute: remittances.send(new FailRemittance({ id: key })),
            }).pipe(Effect.orDie),
      );
      if (hold) {
        if ((yield* DurableDeferred.await(Go)) === "lapsed") return;
      }
      yield* Activity.make({
        name: "draw",
        error: Schema.Union([NoPocket, TooLittle]),
        execute: pockets.send(new Draw({ id: from, amount })),
      }).pipe(
        Carry.withCompensation(() =>
          Activity.make({
            name: "pay-back",
            execute: pockets.send(new PayBack({ id: from, amount })),
          }),
        ),
      );
      yield* Activity.make({
        name: "pay",
        error: NoPocket,
        execute: pockets.send(new Pay({ id: to, amount })),
      });
      yield* Activity.make({
        name: "settle",
        execute: remittances.send(new SettleRemittance({ id: key })),
      });
    });
  }),
);

/** Starts a run for each remittance asked, and tells it how a held one's wait ended. */
export class Carrier extends Domain.Policy("Carrier", {
  from: Remittance,
  on: [RemittanceAsked, RemittanceReleased, RemittanceFailed],
}) {}

export const CarrierLive = Carrier.toLayer(
  Effect.gen(function* () {
    const runs = yield* Carry;
    return Effect.fn(function* ({ source, event }) {
      switch (event._tag) {
        case "RemittanceAsked":
          yield* runs.start(source, {
            from: event.from,
            to: event.to,
            amount: event.amount,
            hold: event.hold,
          });
          return;
        case "RemittanceReleased":
          return yield* runs.get(source).signal(Go, "go");
        case "RemittanceFailed":
          return yield* runs.get(source).signal(Go, "lapsed");
      }
    });
  }),
);

/** Lapses a held remittance nobody releases in time. */
export class Lapser extends Domain.Policy("Lapser", { from: Remittance, on: [RemittanceAsked] }) {}

export const LapserLive = Lapser.toLayer(
  Effect.gen(function* () {
    const remittances = yield* Remittance;
    return Effect.fn(function* ({ source, event }) {
      if (!event.hold) return;
      yield* remittances.schedule(new LapseRemittance({ id: source.id }), { after: "1 hour" });
    });
  }),
);

/** What is drawn from the pockets is paid into one, paid back, or recorded as stranded. */
const NothingIsLost = (m: {
  readonly Pocket: ReadonlyArray<{
    readonly events: ReadonlyArray<{ readonly _tag: string; readonly amount?: number }>;
  }>;
}) => {
  const events = m.Pocket.flatMap((pocket) => pocket.events);
  const sum = (amounts: ReadonlyArray<number>) =>
    amounts.reduce((total, amount) => total + amount, 0);
  const drawn = sum(events.flatMap((event) => (event._tag === "Drawn" ? [event.amount!] : [])));
  const given = sum(
    events.flatMap((event) =>
      event._tag === "Paid" || event._tag === "PaidBack" || event._tag === "Stranded"
        ? [event.amount!]
        : [],
    ),
  );
  return drawn === given;
};

const callers = [
  "OpenPocket",
  "FillPocket",
  "ShutPocket",
  "AskRemittance",
  "ReleaseRemittance",
] as const;

/**
 * Money moved between pockets by a saga: no one command keeps what was drawn equal to what
 * was given, and everything one remittance's run sends does.
 */
export class Remit extends Domain.Model("Remit", {
  aggregates: [Pocket, Remittance],
  policies: [Carrier, Lapser],
  sagas: [Carry],
  invariants: {
    NothingIsLost,
    NoRemittanceLeftMoving: (m) => m.Remittance.every((each) => each.state._tag !== "Moving"),
  },
  eventually: {
    EveryRemittanceEnds: (m) =>
      m.Remittance.every((each) => each.state._tag === "Settled" || each.state._tag === "Failed"),
  },
}) {}

export class RemitApi extends Domain.Api("RemitApi", {
  model: Remit,
  commands: [...callers],
  views: [],
  streams: [],
  queries: [],
}) {}

/** The same, where a caller can draw from a pocket by hand: nothing pays that back. */
export class Bare extends Domain.Model("Bare", {
  aggregates: [Pocket, Remittance],
  policies: [Carrier, Lapser],
  sagas: [Carry],
  invariants: { NothingIsLost },
}) {}

export class BareApi extends Domain.Api("BareApi", {
  model: Bare,
  commands: [...callers, "Draw"],
  views: [],
  streams: [],
  queries: [],
}) {}

/** Draws and pays, and pays nothing back where the pay is refused. */
export class Spill extends Domain.Saga("Spill", {
  key: Schema.String,
  input: { ...Terms, hold: Schema.Boolean },
  rejects: [NoPocket, TooLittle],
}) {}

export const SpillLive = Spill.toLayer(
  Effect.gen(function* () {
    const pockets = yield* Pocket;
    const remittances = yield* Remittance;
    return Effect.fn(function* ({ key, from, to, amount }) {
      yield* Workflow.addFinalizer((exit) =>
        Exit.isSuccess(exit)
          ? Effect.void
          : Activity.make({
              name: "fail",
              execute: remittances.send(new FailRemittance({ id: key })),
            }).pipe(Effect.orDie),
      );
      yield* Activity.make({
        name: "draw",
        error: Schema.Union([NoPocket, TooLittle]),
        execute: pockets.send(new Draw({ id: from, amount })),
      });
      yield* Activity.make({
        name: "pay",
        error: NoPocket,
        execute: pockets.send(new Pay({ id: to, amount })),
      });
      yield* Activity.make({
        name: "settle",
        execute: remittances.send(new SettleRemittance({ id: key })),
      });
    });
  }),
);

export class Spiller extends Domain.Policy("Spiller", {
  from: Remittance,
  on: [RemittanceAsked],
}) {}

export const SpillerLive = Spiller.toLayer(
  Effect.gen(function* () {
    const runs = yield* Spill;
    return Effect.fn(function* ({ source, event }) {
      yield* runs.start(source, {
        from: event.from,
        to: event.to,
        amount: event.amount,
        hold: event.hold,
      });
    });
  }),
);

/** Money drawn and never paid back: a pay refused loses it. */
export class Leaky extends Domain.Model("Leaky", {
  aggregates: [Pocket, Remittance],
  policies: [Spiller],
  sagas: [Spill],
  invariants: { NothingIsLost },
}) {}

export class LeakyApi extends Domain.Api("LeakyApi", {
  model: Leaky,
  commands: [...callers],
  views: [],
  streams: [],
  queries: [],
}) {}

/** Draws first, and only then waits to be released: held, the money is out of every pocket. */
export class Linger extends Domain.Saga("Linger", {
  key: Schema.String,
  input: { ...Terms, hold: Schema.Boolean },
  rejects: [NoPocket, TooLittle],
}) {}

export const LingerLive = Linger.toLayer(
  Effect.gen(function* () {
    const pockets = yield* Pocket;
    const remittances = yield* Remittance;
    return Effect.fn(function* ({ key, from, to, amount, hold }) {
      yield* Workflow.addFinalizer((exit) =>
        Exit.isSuccess(exit)
          ? Effect.void
          : Activity.make({
              name: "fail",
              execute: remittances.send(new FailRemittance({ id: key })),
            }).pipe(Effect.orDie),
      );
      yield* Activity.make({
        name: "draw",
        error: Schema.Union([NoPocket, TooLittle]),
        execute: pockets.send(new Draw({ id: from, amount })),
      }).pipe(
        Linger.withCompensation(() =>
          Activity.make({
            name: "pay-back",
            execute: pockets.send(new PayBack({ id: from, amount })),
          }),
        ),
      );
      if (hold) {
        if ((yield* DurableDeferred.await(Go)) === "lapsed") return;
      }
      yield* Activity.make({
        name: "pay",
        error: NoPocket,
        execute: pockets.send(new Pay({ id: to, amount })),
      });
      yield* Activity.make({
        name: "settle",
        execute: remittances.send(new SettleRemittance({ id: key })),
      });
    });
  }),
);

export class Lingerer extends Domain.Policy("Lingerer", {
  from: Remittance,
  on: [RemittanceAsked, RemittanceReleased, RemittanceFailed],
}) {}

export const LingererLive = Lingerer.toLayer(
  Effect.gen(function* () {
    const runs = yield* Linger;
    return Effect.fn(function* ({ source, event }) {
      switch (event._tag) {
        case "RemittanceAsked":
          yield* runs.start(source, {
            from: event.from,
            to: event.to,
            amount: event.amount,
            hold: event.hold,
          });
          return;
        case "RemittanceReleased":
          return yield* runs.get(source).signal(Go, "go");
        case "RemittanceFailed":
          return yield* runs.get(source).signal(Go, "lapsed");
      }
    });
  }),
);

/** Money drawn before the wait: while a remittance is held, what it drew is nowhere. */
export class Stuck extends Domain.Model("Stuck", {
  aggregates: [Pocket, Remittance],
  policies: [Lingerer],
  sagas: [Linger],
  invariants: { NothingIsLost },
}) {}

export class StuckApi extends Domain.Api("StuckApi", {
  model: Stuck,
  commands: [...callers],
  views: [],
  streams: [],
  queries: [],
}) {}

const NoRemittanceLeftMoving = (m: {
  readonly Remittance: ReadonlyArray<{ readonly state: { readonly _tag: string } }>;
}) => m.Remittance.every((each) => each.state._tag !== "Moving");

/** The same, where a caller can set a settled remittance moving again: its run is over. */
export class Reopened extends Domain.Model("Reopened", {
  aggregates: [Pocket, Remittance],
  policies: [Carrier, Lapser],
  sagas: [Carry],
  invariants: { NoRemittanceLeftMoving },
}) {}

export class ReopenedApi extends Domain.Api("ReopenedApi", {
  model: Reopened,
  commands: [...callers, "ReopenRemittance"],
  views: [],
  streams: [],
  queries: [],
}) {}

/** The same, where a caller can set a held remittance moving behind its run's back. */
export class Rushed extends Domain.Model("Rushed", {
  aggregates: [Pocket, Remittance],
  policies: [Carrier, Lapser],
  sagas: [Carry],
  invariants: { NoRemittanceLeftMoving },
}) {}

export class RushedApi extends Domain.Api("RushedApi", {
  model: Rushed,
  commands: [...callers, "RushRemittance"],
  views: [],
  streams: [],
  queries: [],
}) {}

/** The same, with nothing to lapse a held remittance: one nobody releases never ends. */
export class Unlapsed extends Domain.Model("Unlapsed", {
  aggregates: [Pocket, Remittance],
  policies: [Carrier],
  sagas: [Carry],
  eventually: {
    EveryRemittanceEnds: (m) =>
      m.Remittance.every((each) => each.state._tag === "Settled" || each.state._tag === "Failed"),
  },
}) {}

export class UnlapsedApi extends Domain.Api("UnlapsedApi", {
  model: Unlapsed,
  commands: [...callers],
  views: [],
  streams: [],
  queries: [],
}) {}

/** The same, saying no remittance is left held: one is, until what is scheduled lapses it. */
export class Hasty extends Domain.Model("Hasty", {
  aggregates: [Pocket, Remittance],
  policies: [Carrier, Lapser],
  sagas: [Carry],
  invariants: {
    NoRemittanceLeftHeld: (m) => m.Remittance.every((each) => each.state._tag !== "Held"),
  },
}) {}

export class HastyApi extends Domain.Api("HastyApi", {
  model: Hasty,
  commands: [...callers],
  views: [],
  streams: [],
  queries: [],
}) {}

/** The same wait as `Go`, taken for any text at all. */
const Word = DurableDeferred.make("go", { success: Schema.String });

/** Takes any word but "released" for a lapse, and is told "go": released, it does nothing. */
export class Mishear extends Domain.Saga("Mishear", {
  key: Schema.String,
  input: { ...Terms, hold: Schema.Boolean },
  rejects: [NoPocket, TooLittle],
}) {}

export const MishearLive = Mishear.toLayer(
  Effect.gen(function* () {
    const remittances = yield* Remittance;
    return Effect.fn(function* ({ key, hold }) {
      if (hold) {
        if ((yield* DurableDeferred.await(Word)) !== "released") return;
      }
      yield* Activity.make({
        name: "settle",
        execute: remittances.send(new SettleRemittance({ id: key })),
      });
    });
  }),
);

export class Mumbler extends Domain.Policy("Mumbler", {
  from: Remittance,
  on: [RemittanceAsked, RemittanceReleased, RemittanceFailed],
}) {}

export const MumblerLive = Mumbler.toLayer(
  Effect.gen(function* () {
    const runs = yield* Mishear;
    return Effect.fn(function* ({ source, event }) {
      switch (event._tag) {
        case "RemittanceAsked":
          yield* runs.start(source, {
            from: event.from,
            to: event.to,
            amount: event.amount,
            hold: event.hold,
          });
          return;
        case "RemittanceReleased":
          return yield* runs.get(source).signal(Go, "go");
        case "RemittanceFailed":
          return yield* runs.get(source).signal(Go, "lapsed");
      }
    });
  }),
);

/** A run that does not know the word it is given: a remittance released is left moving. */
export class Deaf extends Domain.Model("Deaf", {
  aggregates: [Pocket, Remittance],
  policies: [Mumbler],
  sagas: [Mishear],
  invariants: { NoRemittanceLeftMoving },
}) {}

export class DeafApi extends Domain.Api("DeafApi", {
  model: Deaf,
  commands: [...callers],
  views: [],
  streams: [],
  queries: [],
}) {}

/** Draws and settles, and records nothing where the draw is refused. */
export class Quit extends Domain.Saga("Quit", {
  key: Schema.String,
  input: { ...Terms, hold: Schema.Boolean },
  rejects: [NoPocket, TooLittle],
}) {}

export const QuitLive = Quit.toLayer(
  Effect.gen(function* () {
    const pockets = yield* Pocket;
    const remittances = yield* Remittance;
    return Effect.fn(function* ({ key, from, amount }) {
      yield* Activity.make({
        name: "draw",
        error: Schema.Union([NoPocket, TooLittle]),
        execute: pockets.send(new Draw({ id: from, amount })),
      }).pipe(
        Quit.withCompensation(() =>
          Activity.make({
            name: "pay-back",
            execute: pockets.send(new PayBack({ id: from, amount })),
          }),
        ),
      );
      yield* Activity.make({
        name: "pay-back",
        execute: pockets.send(new PayBack({ id: from, amount })),
      });
      yield* Activity.make({
        name: "settle",
        execute: remittances.send(new SettleRemittance({ id: key })),
      });
    });
  }),
);

export class Quitter extends Domain.Policy("Quitter", {
  from: Remittance,
  on: [RemittanceAsked],
}) {}

export const QuitterLive = Quitter.toLayer(
  Effect.gen(function* () {
    const runs = yield* Quit;
    return Effect.fn(function* ({ source, event }) {
      yield* runs.start(source, {
        from: event.from,
        to: event.to,
        amount: event.amount,
        hold: false,
      });
    });
  }),
);

/** A run that fails and says so to nobody: its remittance is left moving. */
export class Forgetful extends Domain.Model("Forgetful", {
  aggregates: [Pocket, Remittance],
  policies: [Quitter],
  sagas: [Quit],
  invariants: { NothingIsLost, NoRemittanceLeftMoving },
}) {}

export class ForgetfulApi extends Domain.Api("ForgetfulApi", {
  model: Forgetful,
  commands: [...callers],
  views: [],
  streams: [],
  queries: [],
}) {}

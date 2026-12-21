import * as Domain from "@alchemy.run/domain";
import * as Schema from "effect/Schema";

const Amount = Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 1000 }));
const api = <M extends Domain.Model.Any>(name: string, model: M, commands: ReadonlyArray<string>) =>
  Domain.Api(name, { model, commands: commands as never, views: [], streams: [], queries: [] });

// ── Proved, resting on something nobody declared ───────────────────────────────────────

export class Funded extends Domain.Event("Funded", { amount: Amount }) {}
export class Held extends Domain.Event("Held", { amount: Amount }) {}
export class Spent extends Domain.Event("Spent", { amount: Amount }) {}
export class Short extends Domain.Rejection("Short") {}
export class Capped extends Domain.Rejection("Capped") {}
export class Fund extends Domain.Command("Fund", {
  input: { id: Schema.String, amount: Amount },
  events: [Funded],
  rejects: [Capped],
}) {}
export class Hold extends Domain.Command("Hold", {
  input: { id: Schema.String, amount: Amount },
  events: [Held],
  rejects: [Short],
}) {}
export class Spend extends Domain.Command("Spend", {
  input: { id: Schema.String, amount: Amount },
  events: [Spent],
  rejects: [Short],
}) {}

/**
 * A wallet spends only what it holds, so it is never overdrawn: because no more is held of
 * it than it has, which nobody wrote down.
 */
export class Wallet extends Domain.Aggregate("Wallet", {
  id: Schema.String,
  state: Schema.Struct({ balance: Schema.Int, held: Schema.Int }),
  initial: { balance: 0, held: 0 },
  invariants: {
    NeverOverdrawn: (wallet) => wallet.balance >= 0,
  },
  commands: [Fund, Hold, Spend],
  keyOf: (cmd) => cmd.id,
  decide: {
    Fund: (wallet, cmd) =>
      wallet.balance + cmd.amount > 1_000_000
        ? Capped.make({})
        : [Funded.make({ amount: cmd.amount })],
    Hold: (wallet, cmd) =>
      wallet.held + cmd.amount > wallet.balance
        ? Short.make({})
        : [Held.make({ amount: cmd.amount })],
    Spend: (wallet, cmd) =>
      cmd.amount > wallet.held ? Short.make({}) : [Spent.make({ amount: cmd.amount })],
  },
  evolve: {
    Funded: (wallet, event) => ({ ...wallet, balance: wallet.balance + event.amount }),
    Held: (wallet, event) => ({ ...wallet, held: wallet.held + event.amount }),
    Spent: (wallet, event) => ({
      balance: wallet.balance - event.amount,
      held: wallet.held - event.amount,
    }),
  },
}) {}

export class Wallets extends Domain.Model("Wallets", { aggregates: [Wallet] }) {}
export class WalletsApi extends api("WalletsApi", Wallets, ["Fund", "Hold", "Spend"]) {}

// ── Proved, resting on the same rule said of another kind of state ─────────────────────

export class Asked extends Domain.Event("Asked", { pages: Amount }) {}
export class Printed extends Domain.Event("Printed", {}) {}
export class NotAsked extends Domain.Rejection("NotAsked") {}
export class Ask extends Domain.Command("Ask", {
  input: { id: Schema.String, pages: Amount },
  events: [Asked],
  rejects: [NotAsked],
}) {}
export class Print extends Domain.Command("Print", {
  input: { id: Schema.String },
  events: [Printed],
  rejects: [NotAsked],
}) {}

/** A done job has pages because the asked job it came from had them. */
export class Job extends Domain.Aggregate("Job", {
  id: Schema.String,
  state: Schema.Union([
    Schema.TaggedStruct("Idle", {}),
    Schema.TaggedStruct("Asked", { pages: Schema.Int }),
    Schema.TaggedStruct("Done", { pages: Schema.Int }),
  ]),
  initial: { _tag: "Idle" },
  invariants: {
    ADoneJobHasPages: (job) => job._tag !== "Done" || job.pages > 0,
  },
  commands: [Ask, Print],
  keyOf: (cmd) => cmd.id,
  decide: {
    Ask: (job, cmd) =>
      job._tag === "Idle" ? [Asked.make({ pages: cmd.pages })] : NotAsked.make({}),
    Print: (job) => (job._tag === "Asked" ? [Printed.make({})] : NotAsked.make({})),
  },
  evolve: {
    Asked: (_, event) => ({ _tag: "Asked" as const, pages: event.pages }),
    Printed: (job) => ({ _tag: "Done" as const, pages: job._tag === "Asked" ? job.pages : 0 }),
  },
}) {}

export class Jobs extends Domain.Model("Jobs", { aggregates: [Job] }) {}
export class JobsApi extends api("JobsApi", Jobs, ["Ask", "Print"]) {}

// ── Checked: a whole number with no most ───────────────────────────────────────────────

export class Scored extends Domain.Event("Scored", { points: Schema.Int }) {}
export class NoPoints extends Domain.Rejection("NoPoints") {}
export class Score extends Domain.Command("Score", {
  input: { id: Schema.String, points: Schema.Int },
  events: [Scored],
  rejects: [NoPoints],
}) {}

export class Board extends Domain.Aggregate("Board", {
  id: Schema.String,
  state: Schema.Struct({ points: Schema.Int, plays: Schema.Int }),
  initial: { points: 0, plays: 0 },
  invariants: { PointsNeedPlays: (board) => board.points === 0 || board.plays > 0 },
  commands: [Score],
  keyOf: (cmd) => cmd.id,
  decide: {
    Score: (_board, cmd) =>
      cmd.points < 1 ? NoPoints.make({}) : [Scored.make({ points: cmd.points })],
  },
  evolve: {
    Scored: (board, event) => ({ points: board.points + event.points, plays: board.plays + 1 }),
  },
}) {}

export class Boards extends Domain.Model("Boards", { aggregates: [Board] }) {}
export class BoardsApi extends api("BoardsApi", Boards, ["Score"]) {}

// ── What can happen, and what the engine does not run ──────────────────────────────────

export class Rung extends Domain.Event("Rung", { times: Amount }) {}
export class Ring extends Domain.Command("Ring", {
  input: { id: Schema.String, times: Amount },
  events: [Rung],
  rejects: [],
}) {}

export class Bell extends Domain.Aggregate("Bell", {
  id: Schema.String,
  state: Schema.Struct({ rung: Schema.Int }),
  initial: { rung: 0 },
  invariants: { RungIsCounted: (bell) => bell.rung >= 0 },
  commands: [Ring],
  keyOf: (cmd) => cmd.id,
  decide: { Ring: (_bell, cmd) => [Rung.make({ times: cmd.times })] },
  evolve: { Rung: (_bell, event) => ({ rung: event.times }) },
}) {}

export class Bells extends Domain.Model("Bells", {
  aggregates: [Bell],
  sometimes: {
    ABellIsRung: (bells) => bells.Bell.some((bell) => bell.state.rung > 0),
    ABellIsRungFiveHundredTimes: (bells) =>
      bells.Bell.some((bell) => bell.state.rung * bell.state.rung === 250_000),
  },
}) {}
export class BellsApi extends api("BellsApi", Bells, ["Ring"]) {}

export class Stamped extends Domain.Event("Stamped", { mark: Schema.String }) {}
export class Stamp extends Domain.Command("Stamp", {
  input: { id: Schema.String, mark: Schema.String },
  events: [Stamped],
  rejects: [],
}) {}

export class Letter extends Domain.Aggregate("Letter", {
  id: Schema.String,
  state: Schema.Struct({ mark: Schema.String }),
  initial: { mark: "" },
  invariants: { AMarkIsShort: (letter) => letter.mark.length < 400 },
  commands: [Stamp],
  keyOf: (cmd) => cmd.id,
  decide: {
    Stamp: (_letter, cmd) => [Stamped.make({ mark: 2 ** cmd.mark.length > 8 ? "long" : cmd.mark })],
  },
  evolve: { Stamped: (_letter, event) => ({ mark: event.mark }) },
}) {}

export class Letters extends Domain.Model("Letters", { aggregates: [Letter] }) {}
export class LettersApi extends api("LettersApi", Letters, ["Stamp"]) {}

// ── Checked: a rule of the model, of many instances ────────────────────────────────────

const Side = Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 1000 }));
export class Grown extends Domain.Event("Grown", { by: Side }) {}
export class Grow extends Domain.Command("Grow", {
  input: { id: Schema.String, by: Side },
  events: [Grown],
  rejects: [],
}) {}

export class Plot extends Domain.Aggregate("Plot", {
  id: Schema.String,
  state: Schema.Struct({ side: Side, area: Schema.Int }),
  initial: { side: 0, area: 0 },
  invariants: { AreaIsSideSquared: (plot) => plot.area === plot.side * plot.side },
  commands: [Grow],
  keyOf: (cmd) => cmd.id,
  decide: { Grow: (_plot, cmd) => [Grown.make({ by: cmd.by })] },
  evolve: { Grown: (_plot, event) => ({ side: event.by, area: event.by * event.by }) },
}) {}

export class Plots extends Domain.Model("Plots", {
  aggregates: [Plot],
  invariants: {
    NoPlotIsHuge: (plots) => plots.Plot.every((plot) => plot.state.area < 999_999),
    FewPlots: (plots) => plots.Plot.filter((plot) => plot.state.side > 0).length < 5,
  },
}) {}
export class PlotsApi extends api("PlotsApi", Plots, ["Grow"]) {}

// ── Checked: false of where an instance starts ─────────────────────────────────────────

export class Lit extends Domain.Event("Lit", {}) {}
export class Light extends Domain.Command("Light", {
  input: { id: Schema.String },
  events: [Lit],
  rejects: [],
}) {}

/** A lamp is lit by the first command it is sent: it is not lit before any. */
export class Lamp extends Domain.Aggregate("Lamp", {
  id: Schema.String,
  state: Schema.Struct({ lit: Schema.Boolean }),
  initial: { lit: false },
  invariants: { ALampIsLit: (lamp) => lamp.lit },
  commands: [Light],
  keyOf: (cmd) => cmd.id,
  decide: { Light: () => [Lit.make({})] },
  evolve: { Lit: () => ({ lit: true }) },
}) {}

export class Lamps extends Domain.Model("Lamps", { aggregates: [Lamp] }) {}
export class LampsApi extends api("LampsApi", Lamps, ["Light"]) {}

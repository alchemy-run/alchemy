import * as Domain from "@alchemy.run/domain";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

export class DepotOpened extends Domain.Event("DepotOpened", { grade: Schema.String }) {}
export class CrateStocked extends Domain.Event("CrateStocked", {}) {}
export class CrateLoaded extends Domain.Event("CrateLoaded", { weight: Schema.Number }) {}
export class NoSuchCrate extends Domain.Rejection("NoSuchCrate", {}) {}
export class TooHeavy extends Domain.Rejection("TooHeavy", {}) {}
export class AlreadyOpen extends Domain.Rejection("AlreadyOpen", {}) {}

/** How a depot is graded: a schema names what a search tries. */
const Grade = Schema.Literals(["plain", "cold"]);

/** A depot's sign: held to a pattern no value is made for, so the schema says some. */
const Sign = Schema.String.check(Schema.isPattern(/^S-\d+$/)).annotate({ examples: ["S-1"] });

export class OpenDepot extends Domain.Command("OpenDepot", {
  input: { depotId: Schema.String, grade: Grade, sign: Sign },
  events: [DepotOpened],
  rejects: [AlreadyOpen],
}) {}

/** Held to a pattern no value is found for, with nothing said of what fits it: it is not sent. */
export class SealDepot extends Domain.Command("SealDepot", {
  input: {
    depotId: Schema.String,
    seal: Schema.String.check(Schema.isPattern(/^(?=.*[0-9])(?=.*[A-F])[0-9A-F]{40}(?<!0)$/)),
  },
  events: [],
}) {}

export class Depot extends Domain.Aggregate("Depot", {
  id: Schema.String,
  state: Schema.Struct({ open: Schema.Boolean, grade: Schema.String }),
  initial: { open: false, grade: "plain" },
  commands: [OpenDepot, SealDepot],
  keyOf: (cmd) => cmd.depotId,
  decide: {
    OpenDepot: (depot, cmd) =>
      depot.open ? new AlreadyOpen() : [new DepotOpened({ grade: cmd.grade })],
    SealDepot: () => [],
  },
  evolve: {
    DepotOpened: (_, event) => ({ open: true, grade: event.grade }),
  },
}) {}

export class StockCrate extends Domain.Command("StockCrate", {
  input: { crateId: Schema.String },
  events: [CrateStocked],
}) {}
export class LoadCrate extends Domain.Command("LoadCrate", {
  input: {
    crateId: Schema.String,
    weight: Schema.Int.check(Schema.isGreaterThan(0)),
  },
  events: [CrateLoaded],
  rejects: [NoSuchCrate, TooHeavy],
}) {}

/**
 * A crate a depot keeps: one for each depot, stocked when the depot opens, under an id made
 * of the depot's. It takes loads of no more than 750 each, and nothing adds them up: two
 * loads carry it past what it is said to hold.
 */
export class Crate extends Domain.Aggregate("Crate", {
  id: Schema.String,
  state: Schema.Struct({ stocked: Schema.Boolean, held: Schema.Number }),
  initial: { stocked: false, held: 0 },
  commands: [StockCrate, LoadCrate],
  keyOf: (cmd) => cmd.crateId,
  decide: {
    StockCrate: (crate) => (crate.stocked ? [] : [new CrateStocked({})]),
    LoadCrate: (crate, cmd) =>
      !crate.stocked
        ? new NoSuchCrate()
        : cmd.weight > 750
          ? new TooHeavy()
          : [new CrateLoaded({ weight: cmd.weight })],
  },
  evolve: {
    CrateStocked: (crate) => ({ ...crate, stocked: true }),
    CrateLoaded: (crate, event) => ({ ...crate, held: crate.held + event.weight }),
  },
  invariants: {
    HoldsNoMoreThanItsLimit: (crate) => crate.held <= 750,
  },
}) {}

/** Stocks a depot's crate when the depot opens. */
export class Stocking extends Domain.Policy("Stocking", { from: Depot, on: [DepotOpened] }) {}

export const StockingLive = Stocking.toLayer(
  Effect.gen(function* () {
    const crates = yield* Crate;
    return Effect.fn(function* ({ source }) {
      yield* crates.send(new StockCrate({ crateId: `${source.id}-crate` }));
    });
  }),
);

/**
 * Depots and their crates. A caller is told neither a crate's id nor a weight worth trying:
 * the id is one only the policy makes, and the limit is in a handler.
 */
export class Depots extends Domain.Model("Depots", {
  aggregates: [Depot, Crate],
  policies: [Stocking],
  sometimes: {
    ACrateIsLoaded: (depots) => depots.Crate.some((crate) => crate.state.held > 0),
    AColdDepotOpens: (depots) =>
      depots.Depot.some((depot) => depot.state.open && depot.state.grade === "cold"),
  },
}) {}

export class DepotsApi extends Domain.Api("DepotsApi", {
  model: Depots,
  commands: ["OpenDepot", "SealDepot", "LoadCrate"],
  views: [],
  streams: [],
  queries: [],
}) {}

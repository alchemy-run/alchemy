import * as Domain from "@alchemy.run/domain";
import * as Arr from "effect/Array";
import * as Optic from "effect/Optic";
import * as Option from "effect/Option";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as SchemaIssue from "effect/SchemaIssue";

export const RationState = Schema.Struct({
  // At most three portions, so every list the schema allows is tried.
  portions: Schema.Array(Schema.Int).check(Schema.isMaxLength(3)),
  energy: Schema.Struct({ kcal: Schema.Int }),
  stock: Schema.Struct({ rice: Schema.Int, beans: Schema.Int }),
  lid: Schema.Option(Schema.Int),
  served: Schema.Array(Schema.String).check(Schema.isMaxLength(2)),
});
export type RationState = typeof RationState.Type;

const ration = Optic.id<RationState>();
const portions = ration.key("portions");
// Each portion, and each one a serving may hold.
const each = portions.forEach((portion) => portion);
const servable = portions.forEach((portion) => portion.check(Schema.isLessThanOrEqualTo(500)));
// The energy of a ration, through an iso the code wrote.
const kcal = ration.key("energy").compose(
  Optic.makeIso<{ readonly kcal: number }, number>(
    (energy) => energy.kcal,
    (value) => ({ kcal: value }),
  ),
);
// The first portion, through a lens and a prism the code wrote.
const first = portions.compose(
  Optic.makeLens<ReadonlyArray<number>, number>(
    (list) => list[0] ?? 0,
    (value, list) => (list.length > 0 ? [value, ...list.slice(1)] : list),
  ),
);
const even = Optic.makePrism<number, number>(
  (n) => (n % 2 === 0 ? Result.succeed(n) : Result.fail(new SchemaIssue.MissingKey(undefined))),
  (n) => n,
);
const positive = Optic.fromChecks<number>(Schema.isGreaterThan(0));
const stock = Optic.id<Readonly<Record<string, number>>>().compose(Optic.entries<number>());
const shut = ration.key("lid").compose(Optic.none());
const rest = ration.omit(["portions", "served"]);
const outcome = Optic.id<Result.Result<number, string>>().compose(Optic.success());

export class Portioned extends Domain.Event("Portioned", { grams: Schema.Int }) {}

export class Heated extends Domain.Event("Heated", { kcal: Schema.Int }) {}

export class Halved extends Domain.Event("Halved", {}) {}

export class Opened extends Domain.Event("Opened", { at: Schema.Int }) {}

export class Served extends Domain.Event("Served", { to: Schema.String }) {}

export class Stocked extends Domain.Event("Stocked", { rice: Schema.Int, beans: Schema.Int }) {}

export class Burned extends Domain.Event("Burned", { kcal: Schema.Int }) {}

export class Refused extends Domain.Rejection("Refused", {}) {}

export class Portion extends Domain.Command("Portion", {
  input: { id: Schema.String, grams: Schema.Int },
  events: [Portioned],
  rejects: [Refused],
}) {}

export class Heat extends Domain.Command("Heat", {
  input: { id: Schema.String, kcal: Schema.Int },
  events: [Heated],
  rejects: [Refused],
}) {}

export class Halve extends Domain.Command("Halve", {
  input: { id: Schema.String },
  events: [Halved],
  rejects: [Refused],
}) {}

export class Open extends Domain.Command("Open", {
  input: { id: Schema.String, at: Schema.Int },
  events: [Opened],
  rejects: [Refused],
}) {}

export class Serve extends Domain.Command("Serve", {
  input: { id: Schema.String, to: Schema.String },
  events: [Served],
  rejects: [Refused],
}) {}

export class Stock extends Domain.Command("Stock", {
  input: { id: Schema.String, rice: Schema.Int, beans: Schema.Int },
  events: [Stocked],
  rejects: [Refused],
}) {}

export class Burn extends Domain.Command("Burn", {
  input: { id: Schema.String, kcal: Schema.Int },
  events: [Burned],
}) {}

/** A ration of portions. Burn takes energy without asking how much is left. */
export class Ration extends Domain.Aggregate("Ration", {
  id: Schema.String,
  state: RationState,
  initial: {
    portions: [],
    energy: { kcal: 0 },
    stock: { rice: 0, beans: 0 },
    lid: Option.none(),
    served: [],
  },
  invariants: {
    PortionsArePositive: (state) =>
      Optic.getAll(state, each).every((grams) => Result.isSuccess(positive.getResult(grams))),
    EnergyNeverNegative: (state) => kcal.get(state) >= 0,
    StockNeverNegative: (state) => stock.get(state.stock).every(([, held]) => held >= 0),
    ServedOnce: (state) => Arr.dedupe(state.served).length === state.served.length,
  },
  commands: [Portion, Heat, Halve, Open, Serve, Stock, Burn],
  keyOf: (cmd) => cmd.id,
  decide: {
    Portion: (state, cmd) =>
      Result.isFailure(positive.getResult(cmd.grams)) || state.portions.length >= 3
        ? new Refused({})
        : [new Portioned({ grams: cmd.grams })],
    Heat: (state, cmd) =>
      cmd.kcal < 0 || Option.isSome(state.lid) ? new Refused({}) : [new Heated({ kcal: cmd.kcal })],
    // Halves only an even first portion of at least two grams.
    Halve: (state) =>
      Result.match(even.getResult(first.get(state)), {
        onFailure: () => new Refused({}),
        onSuccess: (grams) => (grams >= 2 ? [new Halved({})] : new Refused({})),
      }),
    Open: (state, cmd) =>
      Result.isSuccess(shut.getResult(state)) ? [new Opened({ at: cmd.at })] : new Refused({}),
    Serve: (state, cmd) =>
      Arr.contains(state.served, cmd.to) ||
      state.served.length >= 2 ||
      Optic.getAll(state, servable).length === 0
        ? new Refused({})
        : [new Served({ to: cmd.to })],
    Stock: (_, cmd) =>
      cmd.rice < 0 || cmd.beans < 0
        ? new Refused({})
        : [new Stocked({ rice: cmd.rice, beans: cmd.beans })],
    Burn: (_, cmd) => [new Burned({ kcal: cmd.kcal })],
  },
  evolve: {
    Portioned: (state, event) => portions.modify((list) => [...list, event.grams])(state),
    Heated: (state, event) => kcal.modify((value) => value + event.kcal)(state),
    Halved: (state) => first.modify((grams) => grams / 2)(state),
    Opened: (state, event) =>
      rest.replace({ ...rest.get(state), lid: Optic.set(event.at, Optic.some<number>()) }, state),
    Served: (state, event) => ({
      ...state,
      served: Arr.takeRight(Arr.append(state.served, event.to), 2),
    }),
    Stocked: (state, event) => {
      const restocked = stock.set([
        ["rice", event.rice],
        ["beans", event.beans],
      ]);
      return { ...state, stock: { rice: restocked.rice ?? 0, beans: restocked.beans ?? 0 } };
    },
    // The energy spent, written into a success and read back out of it.
    Burned: (state, event) =>
      Result.match(outcome.replaceResult(event.kcal, Result.succeed(0)), {
        onFailure: () => state,
        onSuccess: (spent) =>
          kcal.modify((value) => value - Result.getOrElse(outcome.getResult(spent), () => 0))(
            state,
          ),
      }),
  },
}) {}

export class Rations extends Domain.Model("Rations", { aggregates: [Ration] }) {}

export class RationsApi extends Domain.Api("RationsApi", {
  model: Rations,
  commands: ["Portion", "Heat", "Halve", "Open", "Serve", "Stock", "Burn"],
  views: [],
  streams: [],
  queries: [],
}) {}

import * as Domain from "@alchemy.run/domain";
import * as Schema from "effect/Schema";

const Positive = Schema.Int.check(Schema.isGreaterThan(0));
const Few = Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 3 }));

export class Charged extends Domain.Event("Charged", { amount: Few }) {}
export class Paid extends Domain.Event("Paid", { amount: Few }) {}

/** Charges and pays at once: two events, and between them more is owed than ever is after. */
export class Settle extends Domain.Command("Settle", {
  input: { id: Schema.String, amount: Few },
  events: [Charged, Paid],
}) {}
export class Charge extends Domain.Command("Charge", {
  input: { id: Schema.String, amount: Few },
  events: [Charged],
}) {}

/** A tab with a limit that one command goes past, and comes back from, before it is done. */
export class Tab extends Domain.Aggregate("Tab", {
  id: Schema.String,
  state: Schema.Struct({ owed: Schema.Int, charges: Schema.Int }),
  initial: { owed: 0, charges: 0 },
  invariants: {
    WithinTheLimit: (tab) => tab.owed <= 4,
    OwesNoLessThanNothing: (tab) => tab.owed >= 0,
    ChargesAreCounted: (tab) => tab.charges >= 0,
  },
  commands: [Settle, Charge],
  keyOf: (command) => command.id,
  decide: {
    Settle: (_, { amount }) => [new Charged({ amount }), new Paid({ amount })],
    Charge: (tab, { amount }) => (tab.owed + amount <= 4 ? [new Charged({ amount })] : []),
  },
  evolve: {
    Charged: (tab, { amount }) => ({ owed: tab.owed + amount, charges: tab.charges + 1 }),
    Paid: (tab, { amount }) => ({ ...tab, owed: tab.owed - amount }),
  },
}) {}

/** Every charge was for one. */
export class ChargeOne extends Domain.Rewrite("ChargeOne", {
  of: Tab,
  events: { Charged: () => new Charged({ amount: 1 }) },
}) {}

/** No charge was made: what was paid was paid for nothing. */
export class ForgetCharges extends Domain.Rewrite("ForgetCharges", {
  of: Tab,
  events: { Charged: () => null },
}) {}

/** Nothing was paid: what was charged and paid at once is still owed. */
export class ForgetPayments extends Domain.Rewrite("ForgetPayments", {
  of: Tab,
  events: { Paid: () => null },
}) {}

/** Charging less leaves less owed, and what was paid as it was: below nothing. */
export class Lowered extends Domain.Model("Lowered", {
  aggregates: [Tab],
  rewrites: [ChargeOne, ForgetCharges],
}) {}

/** Each payment forgotten leaves more owed: past the limit, and never below nothing. */
export class Unpaid extends Domain.Model("Unpaid", {
  aggregates: [Tab],
  rewrites: [ForgetPayments],
}) {}

const Closed = Schema.TaggedStruct("Closed", { total: Schema.Int });
const Running = Schema.TaggedStruct("Running", { total: Schema.Int, late: Schema.Boolean });

export class Counted extends Domain.Event("Counted", { amount: Positive, late: Schema.Boolean }) {}
export class Ended extends Domain.Event("Ended", {}) {}

export class Count extends Domain.Command("Count", {
  input: { id: Schema.String, amount: Few, late: Schema.Boolean },
  events: [Counted],
}) {}
export class End extends Domain.Command("End", {
  input: { id: Schema.String },
  events: [Ended],
}) {}

/** A meter that runs, then is closed at what it came to. */
export class Meter extends Domain.Aggregate("Meter", {
  id: Schema.String,
  state: Schema.Union([Running, Closed]),
  initial: { _tag: "Running", total: 0, late: false },
  invariants: {
    CountsUp: (meter) => meter.total >= 0,
    /** A late count is a count. */
    LateIsCounted: (meter) => meter._tag !== "Running" || !meter.late || meter.total > 0,
  },
  commands: [Count, End],
  keyOf: (command) => command.id,
  decide: {
    Count: (meter, { amount, late }) =>
      meter._tag === "Running" ? [new Counted({ amount, late })] : [],
    End: (meter) => (meter._tag === "Running" ? [new Ended({})] : []),
  },
  evolve: {
    Counted: (meter, { amount, late }) =>
      meter._tag === "Running"
        ? { ...meter, total: meter.total + amount, late: meter.late || late }
        : meter,
    Ended: (meter) => ({ _tag: "Closed" as const, total: meter.total }),
  },
}) {}

/** Adds what it is given to every count. */
export class CountMore extends Domain.Rewrite("CountMore", {
  of: Meter,
  input: { by: Few },
  events: {
    Counted: (event, { by }) => new Counted({ amount: event.amount + by, late: event.late }),
  },
}) {}

/** Nothing was ever late. */
export class Excuse extends Domain.Rewrite("Excuse", {
  of: Meter,
  events: { Counted: (event) => new Counted({ amount: event.amount, late: false }) },
}) {}

/** Everything counted late never was counted. */
export class DropLate extends Domain.Rewrite("DropLate", {
  of: Meter,
  events: { Counted: (event) => (event.late ? null : event) },
}) {}

/** A state of two kinds, and rewrites one after another in any order. */
export class Metered extends Domain.Model("Metered", {
  aggregates: [Meter],
  rewrites: [CountMore, Excuse, DropLate],
}) {}

const nothing = { views: [], streams: [], queries: [] } as const;
export class LoweredApi extends Domain.Api("LoweredApi", {
  model: Lowered,
  commands: ["Settle", "Charge"],
  ...nothing,
}) {}
export class UnpaidApi extends Domain.Api("UnpaidApi", {
  model: Unpaid,
  commands: ["Settle", "Charge"],
  ...nothing,
}) {}
export class MeteredApi extends Domain.Api("MeteredApi", {
  model: Metered,
  commands: ["Count", "End"],
  ...nothing,
}) {}

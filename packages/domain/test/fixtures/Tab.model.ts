import * as Domain from "@alchemy.run/domain";
import * as BigDecimal from "effect/BigDecimal";
import * as Schema from "effect/Schema";

export class Owed extends Domain.Event("Owed", { owed: Schema.BigDecimal }) {}
export class NotPositive extends Domain.Rejection("NotPositive", {}) {}

export class Charge extends Domain.Command("Charge", {
  input: { id: Schema.String, amount: Schema.BigDecimal },
  events: [Owed],
  rejects: [NotPositive],
}) {}
export class Pay extends Domain.Command("Pay", {
  input: { id: Schema.String, amount: Schema.BigDecimal },
  events: [Owed],
  rejects: [NotPositive],
}) {}
export class Double extends Domain.Command("Double", {
  input: { id: Schema.String },
  events: [Owed],
}) {}

const zero = BigDecimal.fromStringUnsafe("0");
const ten = BigDecimal.fromStringUnsafe("10");

/** A tab of what is owed, in decimals: charged, paid down, never below nothing. */
export class Tab extends Domain.Aggregate("Tab", {
  id: Schema.String,
  state: Schema.Struct({ owed: Schema.BigDecimal }),
  initial: { owed: zero },
  invariants: {
    NeverNegative: (tab) => !BigDecimal.isNegative(tab.owed),
    AtMostOneAndAHalf: (tab) =>
      BigDecimal.isLessThanOrEqualTo(tab.owed, BigDecimal.fromStringUnsafe("1.5")),
  },
  commands: [Charge, Pay, Double],
  keyOf: (cmd) => cmd.id,
  decide: {
    Charge: (state, command) =>
      BigDecimal.isPositive(command.amount)
        ? [new Owed({ owed: BigDecimal.sum(state.owed, command.amount) })]
        : new NotPositive({}),
    Pay: (state, command) =>
      BigDecimal.isPositive(command.amount) &&
      BigDecimal.isLessThanOrEqualTo(command.amount, state.owed)
        ? [new Owed({ owed: BigDecimal.subtract(state.owed, command.amount) })]
        : new NotPositive({}),
    Double: (state) => [
      new Owed({ owed: BigDecimal.multiply(state.owed, BigDecimal.fromStringUnsafe("2")) }),
    ],
  },
  evolve: { Owed: (state, event) => ({ ...state, owed: event.owed }) },
}) {}

/** A meter that reads between nothing and ten, whatever it is turned by. */
export class Meter extends Domain.Aggregate("Meter", {
  id: Schema.String,
  state: Schema.Struct({ reading: Schema.BigDecimal }),
  initial: { reading: zero },
  invariants: {
    InRange: (meter) => BigDecimal.between(meter.reading, { minimum: zero, maximum: ten }),
    BelowTen: (meter) => BigDecimal.isLessThan(meter.reading, ten),
  },
  commands: [Charge],
  keyOf: (cmd) => cmd.id,
  decide: {
    Charge: (state, command) => [
      new Owed({
        owed: BigDecimal.clamp(BigDecimal.sum(state.reading, command.amount), {
          minimum: zero,
          maximum: ten,
        }),
      }),
    ],
  },
  evolve: { Owed: (state, event) => ({ ...state, reading: event.owed }) },
}) {}

export class Tabs extends Domain.Model("Tabs", { aggregates: [Tab] }) {}
export class TabsApi extends Domain.Api("TabsApi", {
  model: Tabs,
  commands: ["Charge", "Pay", "Double"],
}) {}

export class Meters extends Domain.Model("Meters", { aggregates: [Meter] }) {}
export class MetersApi extends Domain.Api("MetersApi", { model: Meters, commands: ["Charge"] }) {}

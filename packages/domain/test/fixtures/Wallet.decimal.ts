import * as Domain from "@alchemy.run/domain";
import * as BigDecimal from "effect/BigDecimal";
import * as Schema from "effect/Schema";

export class Spent extends Domain.Event("Spent", { debit: Schema.BigDecimalFromString }) {}
export class Spend extends Domain.Command("Spend", {
  input: { id: Schema.String, debit: Schema.BigDecimalFromString },
  events: [Spent],
  rejects: [],
}) {}

/** A wallet that lets a spend take it past its limit: a decimal is read and written as text. */
export class Wallet extends Domain.Aggregate("Wallet", {
  id: Schema.String,
  keyOf: (cmd) => cmd.id,
  commands: [Spend],
  state: Schema.Struct({ used: Schema.BigDecimalFromString }),
  initial: { used: BigDecimal.fromStringUnsafe("0") },
  decide: { Spend: (_wallet, cmd) => [Spent.make({ debit: cmd.debit })] },
  evolve: { Spent: (wallet, event) => ({ used: BigDecimal.sum(wallet.used, event.debit) }) },
  invariants: {
    WithinBudget: (wallet) =>
      BigDecimal.isLessThanOrEqualTo(wallet.used, BigDecimal.fromStringUnsafe("100")),
  },
}) {}

export class Purse extends Domain.Model("Purse", { aggregates: [Wallet] }) {}
export class PurseApi extends Domain.Api("PurseApi", { model: Purse, commands: ["Spend"] }) {}

import * as Domain from "@alchemy.run/domain";
import * as Schema from "effect/Schema";

const Amount = Schema.Int.check(Schema.isGreaterThan(0), Schema.isLessThanOrEqualTo(1000));

export class Paid extends Domain.Event("Paid", { amount: Amount }) {}
export class Held extends Domain.Event("Held", { amount: Amount }) {}
export class Released extends Domain.Event("Released", { amount: Amount }) {}
export class Spent extends Domain.Event("Spent", { amount: Amount }) {}
export class Short extends Domain.Rejection("Short") {}

export class PayIn extends Domain.Command("PayIn", {
  input: { id: Schema.String, amount: Amount },
  events: [Paid],
}) {}
export class PlaceHold extends Domain.Command("PlaceHold", {
  input: { id: Schema.String, amount: Amount },
  events: [Held],
  rejects: [Short],
}) {}
export class Release extends Domain.Command("Release", {
  input: { id: Schema.String, amount: Amount },
  events: [Released],
  rejects: [Short],
}) {}
export class Spend extends Domain.Command("Spend", {
  input: { id: Schema.String, amount: Amount },
  events: [Spent],
  rejects: [Short],
}) {}

/**
 * A wallet, and what is held of it for a purchase. Spending takes what was held, so the
 * wallet is never overdrawn: but only because what is held is never more than it has,
 * which nobody wrote down. From a state where more is held than is there, spending it
 * overdraws, and no proof of one step says that state is never reached.
 */
export class Wallet extends Domain.Aggregate("Wallet", {
  id: Schema.String,
  state: Schema.Struct({ balance: Schema.Int, held: Schema.Int }),
  initial: { balance: 0, held: 0 },
  invariants: {
    NeverOverdrawn: (wallet) => wallet.balance >= 0,
  },
  commands: [PayIn, PlaceHold, Release, Spend],
  keyOf: (cmd) => cmd.id,
  decide: {
    PayIn: (_, cmd) => [Paid.make({ amount: cmd.amount })],
    PlaceHold: (wallet, cmd) =>
      wallet.held + cmd.amount <= wallet.balance
        ? [Held.make({ amount: cmd.amount })]
        : Short.make({}),
    Release: (wallet, cmd) =>
      cmd.amount <= wallet.held ? [Released.make({ amount: cmd.amount })] : Short.make({}),
    Spend: (wallet, cmd) =>
      cmd.amount <= wallet.held ? [Spent.make({ amount: cmd.amount })] : Short.make({}),
  },
  evolve: {
    Paid: (wallet, event) => ({ ...wallet, balance: wallet.balance + event.amount }),
    Held: (wallet, event) => ({ ...wallet, held: wallet.held + event.amount }),
    Released: (wallet, event) => ({ ...wallet, held: wallet.held - event.amount }),
    Spent: (wallet, event) => ({
      balance: wallet.balance - event.amount,
      held: wallet.held - event.amount,
    }),
  },
}) {}

export class Dropped extends Domain.Event("Dropped", { amount: Amount }) {}
export class Drop extends Domain.Command("Drop", {
  input: { id: Schema.String, amount: Amount },
  events: [Dropped],
  rejects: [Short],
}) {}
export class Stocked extends Domain.Event("Stocked", { amount: Amount }) {}
export class Stock extends Domain.Command("Stock", {
  input: { id: Schema.String, amount: Amount },
  events: [Stocked],
}) {}
export class Marked extends Domain.Event("Marked", { amount: Amount }) {}
export class Mark extends Domain.Command("Mark", {
  input: { id: Schema.String, amount: Amount },
  events: [Marked],
}) {}

/**
 * A till written the same way, with one thing wrong: marking some of it as held does not
 * ask that there is that much. More can be held than is there, so "no more is held than
 * there is" is not kept, and is not taken. Dropping what is held then overdraws the till:
 * the rule is false, and is broken.
 */
export class Till extends Domain.Aggregate("Till", {
  id: Schema.String,
  state: Schema.Struct({ balance: Schema.Int, held: Schema.Int }),
  initial: { balance: 0, held: 0 },
  invariants: {
    NeverOverdrawn: (till) => till.balance >= 0,
  },
  commands: [Stock, Mark, Drop],
  keyOf: (cmd) => cmd.id,
  decide: {
    Stock: (_, cmd) => [Stocked.make({ amount: cmd.amount })],
    Mark: (_, cmd) => [Marked.make({ amount: cmd.amount })],
    Drop: (till, cmd) =>
      cmd.amount <= till.held ? [Dropped.make({ amount: cmd.amount })] : Short.make({}),
  },
  evolve: {
    Stocked: (till, event) => ({ ...till, balance: till.balance + event.amount }),
    Marked: (till, event) => ({ ...till, held: till.held + event.amount }),
    Dropped: (till, event) => ({
      balance: till.balance - event.amount,
      held: till.held - event.amount,
    }),
  },
}) {}

export class Wallets extends Domain.Model("Wallets", { aggregates: [Wallet, Till] }) {}

export class WalletsApi extends Domain.Api("WalletsApi", {
  model: Wallets,
  commands: ["PayIn", "PlaceHold", "Release", "Spend", "Stock", "Mark", "Drop"],
  views: [],
  streams: [],
  queries: [],
}) {}

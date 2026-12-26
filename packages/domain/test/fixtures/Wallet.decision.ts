import * as Domain from "@alchemy.run/domain";
import * as Effect from "effect/Effect";
import * as RpcMiddleware from "effect/rpc/RpcMiddleware";
import * as Schema from "effect/Schema";

const Amount = Schema.Int.check(Schema.isGreaterThan(0));

/** Whose wallet a caller's own commands are for. */
export class Owner extends Domain.RequestContext<Owner>()(
  "Wallet/Owner",
  Schema.Struct({ wallet: Schema.String }),
) {}

/** Says who is calling. */
export class OwnerSession extends RpcMiddleware.Service<OwnerSession, { provides: Owner }>()(
  "Wallet/OwnerSession",
) {}

export class Spent extends Domain.Event("Spent", { amount: Schema.Int }) {}

export class Earned extends Domain.Event("Earned", { amount: Schema.Int }) {}

export class Broke extends Domain.Rejection("Broke") {}

/** A wallet only decisions record on. */
export class Wallet extends Domain.Aggregate("Wallet", {
  id: Schema.String,
  state: Schema.Struct({ balance: Schema.Int }),
  initial: { balance: 0 },
  invariants: { NeverNegative: (wallet) => wallet.balance >= 0 },
  events: [Spent, Earned],
  evolve: {
    Spent: (wallet, event) => ({ balance: wallet.balance - event.amount }),
    Earned: (wallet, event) => ({ balance: wallet.balance + event.amount }),
  },
}) {}

/** Pays out of the caller's own wallet: its input names only who is paid. */
export class PayMoney extends Domain.Command("PayMoney", {
  middleware: [OwnerSession],
  input: { to: Schema.String, amount: Amount },
  events: [Spent, Earned],
  rejects: [Broke],
}) {}

/** `keyOf` reads whose wallet pays from the command's context. */
export class Pay extends Domain.Decision(PayMoney, {
  reads: { from: Wallet, to: Wallet },
  keyOf: Effect.fn(function* (cmd) {
    return { from: (yield* Owner).wallet, to: cmd.to };
  }),
  decide: ({ from, to }, cmd) =>
    cmd.amount > from.state.balance
      ? new Broke()
      : [
          from.record(new Spent({ amount: cmd.amount })),
          to.record(new Earned({ amount: cmd.amount })),
        ],
  transitions: {
    MoneyIsConserved: ({ before, after }) =>
      after.from.balance + after.to.balance === before.from.balance + before.to.balance,
  },
}) {}

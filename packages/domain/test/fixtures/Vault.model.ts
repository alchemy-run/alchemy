import * as Domain from "@alchemy.run/domain";
import * as Effect from "effect/Effect";
import { Coffer, Deposited, Withdrawn } from "./Coffer.aggregate.ts";
import { DeleteCoffer, DoubleDeposits, DropDeposits, ForgetOwner } from "./Coffer.history.ts";

/** Every deposit and withdrawal, written to a table outside the model. */
export class Slips extends Domain.Projection("Slips", {
  from: [Coffer],
  key: Coffer,
  on: [Deposited, Withdrawn],
}) {}

export const SlipsLive = Slips.toLayer(Effect.succeed(() => Effect.void));

/** Coffers with a slip for every deposit, and nothing that changes what they recorded. */
export class Vault extends Domain.Model("Vault", {
  aggregates: [Coffer],
  projections: [Slips],
  invariants: {
    /** A slip for every deposit the coffers recorded. */
    ASlipForEveryDeposit: (vault) =>
      vault.Slips.filter((slip) => slip.event._tag === "Deposited").length ===
      vault.Coffer.flatMap((coffer) => coffer.events).filter((event) => event._tag === "Deposited")
        .length,
    /** What the coffers hold is what was paid in, less what was taken out. */
    HoldsWhatWasPaidIn: (vault) =>
      vault.Coffer.map((coffer) => coffer.state.balance).reduce((sum, one) => sum + one, 0) ===
      vault.Coffer.flatMap((coffer) =>
        coffer.events.flatMap((event) =>
          event._tag === "Deposited"
            ? [event.amount]
            : event._tag === "Withdrawn"
              ? [-event.amount]
              : [],
        ),
      ).reduce((sum, one) => sum + one, 0),
  },
}) {}

export class VaultApi extends Domain.Api("VaultApi", {
  model: Vault,
  commands: ["Open", "Deposit", "Withdraw"],
  views: [],
  streams: [],
  queries: [],
}) {}

/** The same, with a rewrite that changes only who a coffer belongs to. */
export class Forgetting extends Domain.Model("Forgetting", {
  aggregates: [Coffer],
  projections: [Slips],
  rewrites: [ForgetOwner],
  invariants: {
    ASlipForEveryDeposit: (vault) =>
      vault.Slips.filter((slip) => slip.event._tag === "Deposited").length ===
      vault.Coffer.flatMap((coffer) => coffer.events).filter((event) => event._tag === "Deposited")
        .length,
    /** It reads the balance, which is folded again from the events a rewrite left. */
    HoldsWhatWasPaidIn: (vault) =>
      vault.Coffer.map((coffer) => coffer.state.balance).reduce((sum, one) => sum + one, 0) ===
      vault.Coffer.flatMap((coffer) =>
        coffer.events.flatMap((event) =>
          event._tag === "Deposited"
            ? [event.amount]
            : event._tag === "Withdrawn"
              ? [-event.amount]
              : [],
        ),
      ).reduce((sum, one) => sum + one, 0),
  },
}) {}

export class ForgettingApi extends Domain.Api("ForgettingApi", {
  model: Forgetting,
  commands: ["Open", "Deposit", "Withdraw"],
  views: [],
  streams: [],
  queries: [],
}) {}

/** The same, with rewrites that take deposits away, change what they were, and remove a coffer. */
export class Tampering extends Domain.Model("Tampering", {
  aggregates: [Coffer],
  projections: [Slips],
  rewrites: [DropDeposits, DoubleDeposits, DeleteCoffer],
  invariants: {
    ASlipForEveryDeposit: (vault) =>
      vault.Slips.filter((slip) => slip.event._tag === "Deposited").length ===
      vault.Coffer.flatMap((coffer) => coffer.events).filter((event) => event._tag === "Deposited")
        .length,
    /** Every slip is of an event a coffer holds: until a rewrite takes the deposits away. */
    AtLeastAsManyEventsAsSlips: (vault) =>
      vault.Coffer.map((coffer) => coffer.events.length).reduce((sum, one) => sum + one, 0) >=
      vault.Slips.length,
    /** True, and not proved: a doubled deposit is not the deposit it was, and the proof asks no more. */
    DepositsWereAllPositive: (vault) =>
      vault.Coffer.flatMap((coffer) => coffer.events).every(
        (event) => event._tag !== "Deposited" || event.amount > 0,
      ),
  },
}) {}

export class TamperingApi extends Domain.Api("TamperingApi", {
  model: Tampering,
  commands: ["Open", "Deposit", "Withdraw"],
  views: [],
  streams: [],
  queries: [],
}) {}

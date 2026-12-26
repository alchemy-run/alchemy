import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

export class Overdrawn extends Data.TaggedError("Overdrawn")<{ readonly short: number }> {}

export const Payment = Schema.Struct({ balance: Schema.Int, amount: Schema.Int });

/** A fee of a tenth of the amount, at least one, and a payment the balance does not cover fails. */
export const pay = Effect.fn(function* (payment: typeof Payment.Type) {
  const fee = Math.max(1, Math.floor(payment.amount / 10));
  const total = payment.amount + fee;
  if (total > payment.balance) return yield* new Overdrawn({ short: total - payment.balance });
  return { left: payment.balance - total, fee };
});

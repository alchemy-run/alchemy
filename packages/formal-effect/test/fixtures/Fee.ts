import * as Schema from "effect/Schema";

export const Amount = Schema.Struct({
  amount: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 1000 })),
});

/** Five on an amount over a hundred, and nothing on any other. */
export const fee = (input: typeof Amount.Type) => (input.amount > 100 ? 5 : 0);

/** A rule that is false: the fee on an amount of nothing is not under it. */
export const feeIsUnderTheAmount = (input: typeof Amount.Type) => fee(input) < input.amount;

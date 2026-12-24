import * as Domain from "@alchemy.run/domain";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

export class PaymentRequested extends Domain.Event("PaymentRequested", { amount: Schema.Int }) {}

export class PaymentCharged extends Domain.Event("PaymentCharged", { reference: Schema.String }) {}

export class PaymentRefused extends Domain.Event("PaymentRefused", {}) {}

export class PaymentPostponed extends Domain.Event("PaymentPostponed", {}) {}

export class Pay extends Domain.Command("Pay", {
  input: { id: Schema.String, amount: Schema.Int },
  events: [PaymentRequested],
}) {}

export class Settle extends Domain.Command("Settle", {
  input: { id: Schema.String, reference: Schema.String },
  events: [PaymentCharged],
}) {}

export class Refuse extends Domain.Command("Refuse", {
  input: { id: Schema.String },
  events: [PaymentRefused],
}) {}

export class Postpone extends Domain.Command("Postpone", {
  input: { id: Schema.String },
  events: [PaymentPostponed],
}) {}

export class Payment extends Domain.Aggregate("Payment", {
  id: Schema.String,
  state: Schema.Literals(["New", "Requested", "Charged", "Refused", "Postponed"]),
  initial: "New",
  commands: [Pay, Settle, Refuse, Postpone],
  keyOf: (cmd) => cmd.id,
  decide: {
    Pay: (payment, command) =>
      payment === "New" ? [new PaymentRequested({ amount: command.amount })] : [],
    Settle: (payment, command) =>
      payment === "Requested" ? [new PaymentCharged({ reference: command.reference })] : [],
    Refuse: (payment) => (payment === "Requested" ? [new PaymentRefused({})] : []),
    Postpone: (payment) => (payment === "Requested" ? [new PaymentPostponed({})] : []),
  },
  evolve: {
    PaymentRequested: () => "Requested" as const,
    PaymentCharged: () => "Charged" as const,
    PaymentRefused: () => "Refused" as const,
    PaymentPostponed: () => "Postponed" as const,
  },
}) {}

/** What a charge settled as. */
export class Receipt extends Schema.Class<Receipt>("Receipt")({ reference: Schema.String }) {}

/** The card was declined: an error declared the way "Declare its errors" in the docs declares one. */
export class Declined extends Domain.Rejection("Declined", {}) {}

/** The card network did not answer. */
export class NetworkDown extends Schema.TaggedError<NetworkDown>()("NetworkDown", {}) {}

/** Charges a card. Every answer it gives is an instance of a class. */
export class Card extends Domain.ExternalSystem("Card", {
  charge: {
    args: { paymentId: Schema.String, amount: Schema.Int },
    success: Receipt,
    error: [Declined, NetworkDown],
  },
}) {}

/** Whenever a payment is requested, charge the card, and settle, refuse or postpone it by the answer. */
export class Charge extends Domain.Policy("Charge", {
  from: Payment,
  on: [PaymentRequested],
}) {}

export const ChargeLive = Charge.toLayer(
  Effect.gen(function* () {
    const card = yield* Card;
    const payments = yield* Payment;
    return Effect.fn(function* ({ source, event }) {
      yield* card.charge({ paymentId: source.id, amount: event.amount }).pipe(
        Effect.flatMap((receipt) =>
          payments.send(new Settle({ id: source.id, reference: receipt.reference })),
        ),
        Effect.catchTag("Declined", () => payments.send(new Refuse({ id: source.id }))),
        Effect.catchTag("NetworkDown", () => payments.send(new Postpone({ id: source.id }))),
      );
    });
  }),
);

/**
 * A checkout that charges a card. Its three rules are not true: Card can
 * settle a payment, decline it, or fail to answer.
 */
export class Checkout extends Domain.Model("Checkout", {
  aggregates: [Payment],
  policies: [Charge],
  invariants: {
    NoPaymentIsCharged: (checkout) =>
      checkout.Payment.every((payment) => payment.state !== "Charged"),
    NoPaymentIsRefused: (checkout) =>
      checkout.Payment.every((payment) => payment.state !== "Refused"),
    NoPaymentIsPostponed: (checkout) =>
      checkout.Payment.every((payment) => payment.state !== "Postponed"),
  },
}) {}

export class CheckoutApi extends Domain.Api("CheckoutApi", {
  model: Checkout,
  commands: ["Pay"],
  views: [],
  streams: [],
  queries: [],
}) {}

import * as Ontology from "@alchemy.run/ontology";
import * as Schema from "effect/Schema";

export const AccountId = Schema.String.pipe(Schema.brand("AccountId"));
export type AccountId = typeof AccountId.Type;
export const CustomerId = Schema.String.pipe(Schema.brand("CustomerId"));
export type CustomerId = typeof CustomerId.Type;
export const TransferId = Schema.String.pipe(Schema.brand("TransferId"));
export type TransferId = typeof TransferId.Type;

export const account = (id: string) => AccountId.make(id);
export const customer = (id: string) => CustomerId.make(id);
export const transfer = (id: string) => TransferId.make(id);

/** An amount of money in cents. */
export const Cents = Schema.Int;
export const Negative = Cents.check(Schema.isLessThan(0));
export const NonNegative = Cents.check(Schema.isGreaterThanOrEqualTo(0));

// Kinds of thing, as an aggregate declares them: a name and the schema of its ids.
const kind = <const Name extends string, Id extends Schema.Top>(aggregateName: Name, id: Id) =>
  ({ kind: "Aggregate", aggregateName, definition: { id } }) as const;

export const Account = kind("Account", AccountId);
export const Customer = kind("Customer", CustomerId);
export const Transfer = kind("Transfer", TransferId);

export class HeldBy extends Ontology.Property("HeldBy", Account, Customer).pipe(
  Ontology.functional,
) {}
export class Balance extends Ontology.Property("Balance", Account, Cents).pipe(
  Ontology.functional,
) {}
export class TransferFrom extends Ontology.Property("TransferFrom", Transfer, Account).pipe(
  Ontology.functional,
) {}

/** Derived: the customer who holds the account a transfer left. */
export class SentBy extends Ontology.Property("SentBy", Transfer, Customer).pipe(
  Ontology.superPropertyOf(Ontology.compose(TransferFrom, HeldBy)),
) {}

export class Overdrawn extends Ontology.Class("Overdrawn").pipe(
  Ontology.equivalentTo(Ontology.and(Account, Ontology.some(Balance, Negative))),
) {}

export class PremiumCustomer extends Ontology.Class("PremiumCustomer").pipe(
  Ontology.equivalentTo(Ontology.and(Customer, Ontology.min(Ontology.inverse(HeldBy), 3, Account))),
) {}

export class CheckingAccount extends Ontology.Class("CheckingAccount").pipe(
  Ontology.subClassOf(Account),
) {}

export class SavingsAccount extends Ontology.Class("SavingsAccount").pipe(
  Ontology.subClassOf(Account),
  Ontology.subClassOf(Ontology.exactly(HeldBy, 1, Customer)),
  Ontology.subClassOf(Ontology.only(Balance, NonNegative)),
  Ontology.disjointWith(CheckingAccount),
) {}

export const terms = {
  namespace: "https://acme.example/bank#",
  classes: [Overdrawn, PremiumCustomer, SavingsAccount, CheckingAccount],
  properties: [HeldBy, Balance, TransferFrom, SentBy],
};

/** The bank's ontology, with no rule for who may read: only its store's own reads work. */
export class Bank extends Ontology.Graph("Bank", terms) {}

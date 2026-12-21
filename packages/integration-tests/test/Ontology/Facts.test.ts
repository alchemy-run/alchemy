import * as Domain from "@alchemy.run/domain";
import { InMemory } from "@alchemy.run/domain/InMemory";
import * as Ontology from "@alchemy.run/ontology";
import * as Facts from "@alchemy.run/ontology/Facts";
import * as Lake from "@alchemy.run/ontology/Lake";
import * as OntologySql from "@alchemy.run/ontology/Sql";
import { describe, expect, it } from "@alchemy.run/test";
import { LibsqlClient } from "@effect/sql-libsql";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import { SqlClient } from "effect/sql/SqlClient";

// ---------------------------------------------------------------- a small bank

const AccountId = Schema.String.pipe(Schema.brand("AccountId"));
const CustomerId = Schema.String.pipe(Schema.brand("CustomerId"));
const Cents = Schema.Int;

class CustomerRegistered extends Domain.Event("CustomerRegistered", { name: Schema.String }) {}
class RegisterCustomer extends Domain.Command("RegisterCustomer", {
  input: { customerId: CustomerId, name: Schema.String },
  events: [CustomerRegistered],
}) {}
class Customer extends Domain.Aggregate("Customer", {
  id: CustomerId,
  state: Schema.Struct({}),
  initial: {},
  commands: [RegisterCustomer],
  keyOf: (command) => command.customerId,
  decide: { RegisterCustomer: (_, { name }) => [new CustomerRegistered({ name })] },
  evolve: { CustomerRegistered: (s) => s },
}) {}

class AccountOpened extends Domain.Event("AccountOpened", { customerId: CustomerId }) {}
class MoneyMoved extends Domain.Event("MoneyMoved", { amount: Cents, balanceAfter: Cents }) {}
class AccountClosed extends Domain.Event("AccountClosed") {}
class TagAdded extends Domain.Event("TagAdded", { tag: Schema.String }) {}
class TagRemoved extends Domain.Event("TagRemoved", { tag: Schema.String }) {}
class OpenAccount extends Domain.Command("OpenAccount", {
  input: { accountId: AccountId, customerId: CustomerId },
  events: [AccountOpened],
}) {}
class MoveMoney extends Domain.Command("MoveMoney", {
  input: { accountId: AccountId, amount: Cents },
  events: [MoneyMoved],
}) {}
class CloseAccount extends Domain.Command("CloseAccount", {
  input: { accountId: AccountId },
  events: [AccountClosed],
}) {}
class AddTag extends Domain.Command("AddTag", {
  input: { accountId: AccountId, tag: Schema.String },
  events: [TagAdded],
}) {}
class RemoveTag extends Domain.Command("RemoveTag", {
  input: { accountId: AccountId, tag: Schema.String },
  events: [TagRemoved],
}) {}
class Account extends Domain.Aggregate("Account", {
  id: AccountId,
  state: Schema.Struct({ balance: Cents }),
  initial: { balance: 0 },
  commands: [OpenAccount, MoveMoney, CloseAccount, AddTag, RemoveTag],
  keyOf: (command) => command.accountId,
  decide: {
    OpenAccount: (_, { customerId }) => [new AccountOpened({ customerId })],
    MoveMoney: (account, { amount }) => [
      new MoneyMoved({ amount, balanceAfter: account.balance + amount }),
    ],
    CloseAccount: () => [new AccountClosed()],
    AddTag: (_, { tag }) => [new TagAdded({ tag })],
    RemoveTag: (_, { tag }) => [new TagRemoved({ tag })],
  },
  evolve: {
    AccountOpened: (s) => s,
    MoneyMoved: (_, event) => ({ balance: event.balanceAfter }),
    AccountClosed: (s) => s,
    TagAdded: (s) => s,
    TagRemoved: (s) => s,
  },
}) {}

/** Money out of an account, in total: something only a view can add up. */
class Outflow extends Domain.View("Outflow", {
  from: [Account],
  key: Account,
  state: Schema.Struct({ total: Cents }),
  initial: { total: 0 },
  evolve: {
    MoneyMoved: (s, event) => ({ total: s.total + (event.amount < 0 ? -event.amount : 0) }),
  },
}) {}

// ---------------------------------------------------------------- its ontology

class HeldBy extends Ontology.Property("HeldBy", Account, Customer).pipe(
  Ontology.functional,
  Ontology.on(AccountOpened, (event) => event.customerId),
  Ontology.on(AccountClosed, () => undefined),
) {}
class Balance extends Ontology.Property("Balance", Account, Cents).pipe(
  Ontology.functional,
  Ontology.on(MoneyMoved, (event) => event.balanceAfter),
) {}
/** An account has several tags, added and removed one at a time. */
class Tagged extends Ontology.Property("Tagged", Account, Schema.String).pipe(
  Ontology.on(TagAdded, (event) => event.tag),
  Ontology.retractOn(TagRemoved, (event) => event.tag),
) {}
class Named extends Ontology.Property("Named", Customer, Schema.String).pipe(
  Ontology.on(CustomerRegistered, (event) => event.name),
) {}
class TotalOutflow extends Ontology.Property("TotalOutflow", Account, Cents).pipe(
  Ontology.functional,
  Facts.readFrom(Outflow, (state) => state.total),
) {}

class Overdrawn extends Ontology.Class("Overdrawn").pipe(
  Ontology.equivalentTo(
    Ontology.and(Account, Ontology.some(Balance, Cents.check(Schema.isLessThan(0)))),
  ),
) {}
class HighOutflow extends Ontology.Class("HighOutflow").pipe(
  Ontology.equivalentTo(
    Ontology.and(
      Account,
      Ontology.some(TotalOutflow, Cents.check(Schema.isGreaterThanOrEqualTo(500))),
    ),
  ),
) {}
class Busy extends Ontology.Class("Busy").pipe(
  Ontology.equivalentTo(Ontology.and(Customer, Ontology.min(Ontology.inverse(HeldBy), 2, Account))),
) {}

class BankOntology extends Ontology.Graph("Bank", {
  namespace: "https://acme.example/bank#",
  classes: [Overdrawn, HighOutflow, Busy],
  properties: [HeldBy, Balance, Tagged, Named, TotalOutflow],
}) {}

class AccountFacts extends Facts.Projection("AccountFacts", {
  from: Account,
  properties: [HeldBy, Balance, Tagged],
}) {}
class CustomerFacts extends Facts.Projection("CustomerFacts", {
  from: Customer,
  properties: [Named],
}) {}
class OutflowFacts extends Facts.Projection("OutflowFacts", {
  from: Outflow,
  properties: [TotalOutflow],
}) {}

class Bank extends Domain.Model("Bank", {
  aggregates: [Customer, Account],
  views: [Outflow],
  projections: [AccountFacts, CustomerFacts, OutflowFacts],
}) {}

/** The bank, with its ontology's facts kept in `store`. */
const bankOn = <A, E>(store: Layer.Layer<A | Ontology.StoreKey<"Bank">, E>) =>
  Bank.layer(
    Layer.mergeAll(
      Facts.toLayer(AccountFacts, BankOntology),
      Facts.toLayer(CustomerFacts, BankOntology),
      Facts.toLayer(OutflowFacts, BankOntology),
    ),
  ).pipe(Layer.provideMerge(Layer.mergeAll(InMemory, store)));

const BankLive = bankOn(Ontology.MemoryStore(BankOntology));
/** The same bank, with its facts in the tables of a SQLite database. */
const Sqlite = LibsqlClient.layer({ url: ":memory:" });
const BankInSql = bankOn(OntologySql.Store(BankOntology).pipe(Layer.provideMerge(Sqlite)));

// The same bank, each statement a row of a table that is only appended to.
class AccountHistory extends Facts.Projection("AccountHistory", {
  from: Account,
  properties: [HeldBy, Balance, Tagged],
}) {}
class CustomerHistory extends Facts.Projection("CustomerHistory", {
  from: Customer,
  properties: [Named],
}) {}
// Every event of an account, as it was recorded.
class AccountEvents extends Lake.Events("AccountEvents", { from: Account }) {}
class LakeBank extends Domain.Model("LakeBank", {
  aggregates: [Customer, Account],
  projections: [AccountHistory, CustomerHistory, AccountEvents],
}) {}
const BankInLake = LakeBank.layer(
  Layer.mergeAll(
    Lake.toLayer(AccountHistory, BankOntology),
    Lake.toLayer(CustomerHistory, BankOntology),
    Lake.eventsToLayer(AccountEvents),
  ),
).pipe(
  Layer.provideMerge(
    Layer.mergeAll(
      InMemory,
      Layer.mergeAll(Lake.SqlWriter(), Lake.Store(BankOntology, { events: [AccountEvents] })).pipe(
        Layer.provideMerge(LibsqlClient.layer({ url: ":memory:" })),
      ),
    ),
  ),
);

const sam = CustomerId.make("sam");
const a1 = AccountId.make("a-1");
const a2 = AccountId.make("a-2");
const sorted = <A>(items: ReadonlyArray<A>) => [...items].map(String).sort();

describe("Ontology facts from a Domain model", { tags: ["unit", "local"] }, () => {
  it.live("an aggregate is a class, and its events state its properties", () =>
    Effect.gen(function* () {
      const customers = yield* Customer;
      const accounts = yield* Account;
      const store = yield* BankOntology.Store;
      yield* CustomerFacts.caughtUp(
        yield* customers.send(new RegisterCustomer({ customerId: sam, name: "Sam" })),
      );
      yield* accounts.send(new OpenAccount({ accountId: a1, customerId: sam }));
      yield* accounts.send(new OpenAccount({ accountId: a2, customerId: sam }));
      yield* AccountFacts.caughtUp(
        yield* accounts.send(new MoveMoney({ accountId: a1, amount: -20 })),
      );
      yield* AccountFacts.caughtUp(
        yield* accounts.send(new MoveMoney({ accountId: a2, amount: 75 })),
      );

      expect(yield* store.values(HeldBy, a1)).toEqual([sam]);
      expect(yield* store.values(Named, sam)).toEqual(["Sam"]);
      expect(yield* store.members(Overdrawn)).toEqual([a1]);
      expect(yield* store.members(Busy)).toEqual([sam]);

      // A later event changes what is true.
      yield* AccountFacts.caughtUp(
        yield* accounts.send(new MoveMoney({ accountId: a1, amount: 50 })),
      );
      expect(yield* store.members(Overdrawn)).toEqual([]);

      // An event that states `undefined` takes the value back.
      yield* AccountFacts.caughtUp(yield* accounts.send(new CloseAccount({ accountId: a2 })));
      expect(yield* store.values(HeldBy, a2)).toEqual([]);
      expect(yield* store.members(Busy)).toEqual([]);
    }).pipe(Effect.provide(BankLive)),
  );

  it.live("an event takes one value of a property back, and leaves the others", () =>
    Effect.gen(function* () {
      const accounts = yield* Account;
      const store = yield* BankOntology.Store;
      yield* accounts.send(new OpenAccount({ accountId: a1, customerId: sam }));
      yield* accounts.send(new AddTag({ accountId: a1, tag: "joint" }));
      yield* accounts.send(new AddTag({ accountId: a1, tag: "savings" }));
      yield* AccountFacts.caughtUp(
        yield* accounts.send(new RemoveTag({ accountId: a1, tag: "joint" })),
      );
      // The other tag is kept, and so is who holds the account.
      expect(yield* store.values(Tagged, a1)).toEqual(["savings"]);
      expect(yield* store.values(HeldBy, a1)).toEqual([sam]);
    }).pipe(Effect.provide(BankLive)),
  );

  it.live("one value is taken back in SQL tables", () =>
    Effect.gen(function* () {
      const accounts = yield* Account;
      const store = yield* BankOntology.Store;
      yield* accounts.send(new OpenAccount({ accountId: a1, customerId: sam }));
      yield* accounts.send(new AddTag({ accountId: a1, tag: "joint" }));
      yield* accounts.send(new AddTag({ accountId: a1, tag: "savings" }));
      yield* AccountFacts.caughtUp(
        yield* accounts.send(new RemoveTag({ accountId: a1, tag: "joint" })),
      );
      // The other tag is kept, and so is who holds the account.
      expect(yield* store.values(Tagged, a1)).toEqual(["savings"]);
      expect(yield* store.values(HeldBy, a1)).toEqual([sam]);
    }).pipe(Effect.provide(BankInSql)),
  );

  it.live("one value is taken back in a lake", () =>
    Effect.gen(function* () {
      const accounts = yield* Account;
      const store = yield* BankOntology.Store;
      yield* accounts.send(new OpenAccount({ accountId: a1, customerId: sam }));
      yield* accounts.send(new AddTag({ accountId: a1, tag: "joint" }));
      yield* accounts.send(new AddTag({ accountId: a1, tag: "savings" }));
      yield* AccountHistory.caughtUp(
        yield* accounts.send(new RemoveTag({ accountId: a1, tag: "joint" })),
      );
      // The other tag is kept, and so is who holds the account.
      expect(yield* store.values(Tagged, a1)).toEqual(["savings"]);
      expect(yield* store.values(HeldBy, a1)).toEqual([sam]);
    }).pipe(Effect.provide(BankInLake)),
  );

  it.live("a property read from a view follows the view's state", () =>
    Effect.gen(function* () {
      const accounts = yield* Account;
      const store = yield* BankOntology.Store;
      yield* accounts.send(new OpenAccount({ accountId: a1, customerId: sam }));
      yield* OutflowFacts.caughtUp(
        yield* accounts.send(new MoveMoney({ accountId: a1, amount: -300 })),
      );
      expect(yield* store.values(TotalOutflow, a1)).toEqual([300]);
      expect(yield* store.members(HighOutflow)).toEqual([]);
      yield* OutflowFacts.caughtUp(
        yield* accounts.send(new MoveMoney({ accountId: a1, amount: -250 })),
      );
      expect(yield* store.values(TotalOutflow, a1)).toEqual([550]);
      expect(sorted(yield* store.members(HighOutflow))).toEqual(["a-1"]);
    }).pipe(Effect.provide(BankLive)),
  );

  it.live("events fill tables any SQL can query", () =>
    Effect.gen(function* () {
      const customers = yield* Customer;
      const accounts = yield* Account;
      const store = yield* BankOntology.Store;
      const sql = yield* SqlClient;
      yield* CustomerFacts.caughtUp(
        yield* customers.send(new RegisterCustomer({ customerId: sam, name: "Sam" })),
      );
      yield* accounts.send(new OpenAccount({ accountId: a1, customerId: sam }));
      yield* accounts.send(new OpenAccount({ accountId: a2, customerId: sam }));
      yield* accounts.send(new MoveMoney({ accountId: a2, amount: 75 }));
      yield* AccountFacts.caughtUp(
        yield* accounts.send(new MoveMoney({ accountId: a1, amount: -20 })),
      );

      // The ontology's own reads, answered by queries.
      expect(yield* store.members(Overdrawn)).toEqual([a1]);
      expect(yield* store.members(Busy)).toEqual([sam]);

      // The same facts, with nothing of the ontology: tables, and a view per computed class.
      const rows = yield* sql.unsafe<{ id: string; balance: number; name: string }>(
        `SELECT a.id AS id, a.balance AS balance, n.value AS name
           FROM account a JOIN named n ON n.subject = a.held_by
          WHERE a.id IN (SELECT id FROM overdrawn)`,
      );
      expect(rows.map((row) => [row.id, row.balance, row.name])).toEqual([["a-1", -20, "Sam"]]);
    }).pipe(Effect.provide(BankInSql)),
  );

  it.live("events become rows of a lake, and its views are the tables", () =>
    Effect.gen(function* () {
      const customers = yield* Customer;
      const accounts = yield* Account;
      const store = yield* BankOntology.Store;
      const sql = yield* SqlClient;
      yield* CustomerHistory.caughtUp(
        yield* customers.send(new RegisterCustomer({ customerId: sam, name: "Sam" })),
      );
      yield* accounts.send(new OpenAccount({ accountId: a1, customerId: sam }));
      yield* accounts.send(new OpenAccount({ accountId: a2, customerId: sam }));
      yield* AccountHistory.caughtUp(
        yield* accounts.send(new MoveMoney({ accountId: a1, amount: -20 })),
      );
      expect(yield* store.members(Overdrawn)).toEqual([a1]);
      expect(yield* store.members(Busy)).toEqual([sam]);

      yield* accounts.send(new MoveMoney({ accountId: a1, amount: 50 }));
      yield* AccountHistory.caughtUp(yield* accounts.send(new CloseAccount({ accountId: a2 })));
      expect(yield* store.members(Overdrawn)).toEqual([]);
      expect(yield* store.values(HeldBy, a2)).toEqual([]);
      expect(yield* store.members(Busy)).toEqual([]);

      // The views are the tables a SQL store keeps.
      const rows = yield* sql.unsafe<{ id: string; balance: number; held_by: string | null }>(
        `SELECT id, balance, held_by FROM account ORDER BY id`,
      );
      expect(rows.map((row) => [row.id, row.balance, row.held_by])).toEqual([
        ["a-1", 30, "sam"],
        ["a-2", null, null],
      ]);
      // Nothing was overwritten: what an account's balance has been is still there.
      const history = yield* sql.unsafe<{ integer: number }>(
        `SELECT "integer" FROM facts WHERE term = 'Balance' AND subject = 'a-1' ORDER BY seq`,
      );
      expect(history.map((row) => row.integer)).toEqual([-20, 30]);

      // The events themselves are there too: a view per kind, a column per field.
      yield* AccountEvents.caughtUp(
        yield* accounts.send(new MoveMoney({ accountId: a1, amount: 5 })),
      );
      const moved = yield* sql.unsafe<{ subject: string; amount: number; balance_after: number }>(
        `SELECT subject, amount, balance_after FROM money_moved ORDER BY seq`,
      );
      expect(moved.map((row) => [row.subject, row.amount, row.balance_after])).toEqual([
        ["a-1", -20, -20],
        ["a-1", 50, 30],
        ["a-1", 5, 35],
      ]);
      const opened = yield* sql.unsafe<{ subject: string; customer_id: string }>(
        `SELECT subject, customer_id FROM account_opened ORDER BY subject`,
      );
      expect(opened.map((row) => [row.subject, row.customer_id])).toEqual([
        ["a-1", "sam"],
        ["a-2", "sam"],
      ]);
      // An event takes nothing from the facts: the balance is still the last one stated.
      expect(yield* store.values(Balance, a1)).toEqual([35]);
    }).pipe(Effect.provide(BankInLake)),
  );

  it("a value outside the property's range is a type error", () => {
    Ontology.Property("HeldBy", Account, Customer).pipe(
      // @ts-expect-error an amount is not a customer
      Ontology.on(MoneyMoved, (event) => event.amount),
    );
    Ontology.Property("Balance", Account, Cents).pipe(
      // @ts-expect-error a customer id is not an amount
      Facts.readFrom(Outflow, () => sam),
    );
  });
});

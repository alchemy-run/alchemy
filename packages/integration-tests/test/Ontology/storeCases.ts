import * as Domain from "@alchemy.run/domain";
import * as Ontology from "@alchemy.run/ontology";
import * as Lake from "@alchemy.run/ontology/Lake";
import { type Dialect, render } from "@alchemy.run/ontology/SqlCompile";
import { expect } from "@alchemy.run/test";
import * as Effect from "effect/Effect";
import type * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import {
  Account,
  account,
  Balance,
  Bank,
  Cents,
  CheckingAccount,
  Customer,
  customer,
  HeldBy,
  Negative,
  Overdrawn,
  PremiumCustomer,
  SavingsAccount,
  SentBy,
  terms,
  Transfer,
  transfer,
  TransferFrom,
} from "./bank.ts";

/** The store of an ontology, as the suite under test keeps it. */
export type StoreOf = <Name extends string>(
  ontology: Ontology.Ontology<Name, any>,
) => Layer.Layer<Ontology.StoreKey<Name>, unknown>;

export const sam = customer("sam");
export const kim = customer("kim");

/** Sam holds three accounts, one overdrawn; Kim holds one. */
const seed = Effect.gen(function* () {
  const store = yield* Bank.Store;
  yield* store.assert(HeldBy, account("a-1"), sam);
  yield* store.assert(HeldBy, account("a-2"), sam);
  yield* store.assert(HeldBy, account("a-3"), sam);
  yield* store.assert(HeldBy, account("a-4"), kim);
  yield* store.assert(Balance, account("a-1"), 500);
  yield* store.assert(Balance, account("a-2"), -20);
  yield* store.assert(Balance, account("a-4"), -5);
  yield* store.assert(TransferFrom, transfer("t-1"), account("a-2"));
  return store;
});

export const sorted = <A>(items: ReadonlyArray<A>) => [...items].map(String).sort();

/**
 * What every store of an ontology answers, whatever keeps its facts: each
 * case runs on the store `storeOf` gives, which starts with no facts.
 */
export const storeCases: Record<string, (storeOf: StoreOf) => Effect.Effect<void, unknown>> = {
  "computes a defined class from its expression": (storeOf) =>
    Effect.gen(function* () {
      const store = yield* seed;
      expect(sorted(yield* store.members(Overdrawn))).toEqual(["a-2", "a-4"]);
      expect(yield* store.has(Overdrawn, account("a-1"))).toBe(false);
      // Membership follows the facts.
      yield* store.assert(Balance, account("a-2"), 10);
      expect(sorted(yield* store.members(Overdrawn))).toEqual(["a-4"]);
    }).pipe(Effect.provide(storeOf(Bank))),

  "counts over an inverse property": (storeOf) =>
    Effect.gen(function* () {
      const store = yield* seed;
      expect(sorted(yield* store.members(PremiumCustomer))).toEqual(["sam"]);
      expect(sorted(yield* store.values(Ontology.inverse(HeldBy), sam))).toEqual([
        "a-1",
        "a-2",
        "a-3",
      ]);
      yield* store.retract(HeldBy, account("a-3"));
      expect(yield* store.members(PremiumCustomer)).toEqual([]);
    }).pipe(Effect.provide(storeOf(Bank))),

  "derives a property from a chain": (storeOf) =>
    Effect.gen(function* () {
      const store = yield* seed;
      expect(yield* store.values(SentBy, transfer("t-1"))).toEqual([sam]);
      expect(yield* store.subjects(SentBy, sam)).toEqual([transfer("t-1")]);
      // An expression nobody named, composed where it is asked.
      const sentByPremium = Ontology.and(Transfer, Ontology.some(SentBy, PremiumCustomer));
      expect(yield* store.members(sentByPremium)).toEqual([transfer("t-1")]);
      // And asked of one individual.
      expect(yield* store.has(sentByPremium, transfer("t-1"))).toBe(true);
      expect(yield* store.has(sentByPremium, transfer("t-2"))).toBe(false);
    }).pipe(Effect.provide(storeOf(Bank))),

  "asks about every value of a property derived from a chain": (storeOf) =>
    Effect.gen(function* () {
      const store = yield* seed;
      expect(
        yield* store.members(Ontology.and(Transfer, Ontology.only(SentBy, PremiumCustomer))),
      ).toEqual([transfer("t-1")]);
    }).pipe(Effect.provide(storeOf(Bank))),

  "counts the values of a property derived from a chain": (storeOf) =>
    Effect.gen(function* () {
      const store = yield* seed;
      expect(yield* store.members(Ontology.and(Transfer, Ontology.min(SentBy, 1)))).toEqual([
        transfer("t-1"),
      ]);
      expect(yield* store.members(Ontology.and(Transfer, Ontology.max(SentBy, 0)))).toEqual([]);
    }).pipe(Effect.provide(storeOf(Bank))),

  "the subject of a property is of its domain, and its value of its range": (storeOf) =>
    Effect.gen(function* () {
      const store = yield* seed;
      expect(sorted(yield* store.members(Ontology.toClass(Account)))).toEqual([
        "a-1",
        "a-2",
        "a-3",
        "a-4",
      ]);
      expect(sorted(yield* store.members(Ontology.toClass(Customer)))).toEqual(["kim", "sam"]);
    }).pipe(Effect.provide(storeOf(Bank))),

  "many writes at once have the outcome of making them in order": (storeOf) =>
    Effect.gen(function* () {
      const store = yield* seed;
      yield* store.apply([
        // The last value stated is the one kept.
        { _tag: "Assert", property: Balance, subject: account("a-1"), value: 10 },
        { _tag: "Assert", property: Balance, subject: account("a-1"), value: 20 },
        // One value is taken back only where it is the value held.
        { _tag: "Retract", property: Balance, subject: account("a-2"), value: 999 },
        { _tag: "Retract", property: Balance, subject: account("a-4"), value: -5 },
        { _tag: "Retract", property: HeldBy, subject: account("a-3") },
        // Stated and taken back again, in either order.
        { _tag: "Assert", property: HeldBy, subject: account("a-5"), value: kim },
        { _tag: "Retract", property: HeldBy, subject: account("a-5"), value: kim },
        { _tag: "Assert", property: Balance, subject: account("a-6"), value: 1 },
        { _tag: "Retract", property: Balance, subject: account("a-6") },
        { _tag: "Assert", property: Balance, subject: account("a-6"), value: 2 },
        // A property that keeps each value.
        { _tag: "Assert", property: SentBy, subject: transfer("t-2"), value: sam },
        { _tag: "Assert", property: SentBy, subject: transfer("t-2"), value: kim },
        { _tag: "Retract", property: SentBy, subject: transfer("t-2"), value: sam },
        { _tag: "Assert", property: SentBy, subject: transfer("t-3"), value: sam },
        { _tag: "Retract", property: SentBy, subject: transfer("t-3") },
        { _tag: "Assert", property: SentBy, subject: transfer("t-3"), value: kim },
        { _tag: "Declare", class: CheckingAccount, individual: account("a-7") },
        { _tag: "Declare", class: CheckingAccount, individual: account("a-8") },
        { _tag: "Undeclare", class: CheckingAccount, individual: account("a-8") },
      ]);
      expect(yield* store.values(Balance, account("a-1"))).toEqual([20]);
      expect(yield* store.values(Balance, account("a-2"))).toEqual([-20]);
      expect(yield* store.values(Balance, account("a-4"))).toEqual([]);
      expect(yield* store.values(HeldBy, account("a-3"))).toEqual([]);
      expect(yield* store.values(HeldBy, account("a-5"))).toEqual([]);
      expect(yield* store.values(Balance, account("a-6"))).toEqual([2]);
      expect(sorted(yield* store.values(SentBy, transfer("t-2")))).toEqual(["kim"]);
      expect(sorted(yield* store.values(SentBy, transfer("t-3")))).toEqual(["kim"]);
      expect(sorted(yield* store.members(CheckingAccount))).toEqual(["a-7"]);
      // What an earlier write stated is taken back by a later one.
      yield* store.apply([
        { _tag: "Retract", property: SentBy, subject: transfer("t-2"), value: kim },
        { _tag: "Undeclare", class: CheckingAccount, individual: account("a-7") },
        { _tag: "Assert", property: HeldBy, subject: account("a-4"), value: sam },
      ]);
      expect(yield* store.values(SentBy, transfer("t-2"))).toEqual([]);
      expect(yield* store.members(CheckingAccount)).toEqual([]);
      expect(yield* store.values(HeldBy, account("a-4"))).toEqual(["sam"]);
      yield* store.apply([]);
    }).pipe(Effect.provide(storeOf(Bank))),

  "many subjects are read at once, and several classes asked of one individual": (storeOf) =>
    Effect.gen(function* () {
      const store = yield* seed;
      const pairs = (found: ReadonlyArray<readonly [unknown, unknown]>) =>
        found.map(([subject, value]) => `${String(subject)}=${String(value)}`).sort();
      // A subject with no value has no pair, and nor does one nothing is known of.
      expect(
        pairs(
          yield* store.pairs(Balance, [
            account("a-1"),
            account("a-2"),
            account("a-3"),
            account("a-9"),
          ]),
        ),
      ).toEqual(["a-1=500", "a-2=-20"]);
      expect(pairs(yield* store.pairs(HeldBy, [account("a-1"), account("a-4")]))).toEqual([
        "a-1=sam",
        "a-4=kim",
      ]);
      // A property read backwards, and one derived from a chain.
      expect(pairs(yield* store.pairs(Ontology.inverse(HeldBy), [sam, kim]))).toEqual([
        "kim=a-4",
        "sam=a-1",
        "sam=a-2",
        "sam=a-3",
      ]);
      expect(pairs(yield* store.pairs(SentBy, [transfer("t-1"), transfer("t-2")]))).toEqual([
        "t-1=sam",
      ]);
      expect(yield* store.pairs(Balance, [])).toEqual([]);
      expect(
        yield* store.hasEach(
          [Overdrawn, Ontology.toClass(Account), SavingsAccount],
          account("a-2"),
        ),
      ).toEqual([true, true, false]);
      expect(yield* store.hasEach([Overdrawn], account("a-1"))).toEqual([false]);
      expect(yield* store.hasEach([], account("a-1"))).toEqual([]);
    }).pipe(Effect.provide(storeOf(Bank))),

  "a functional property keeps one value; another keeps each": (storeOf) =>
    Effect.gen(function* () {
      const store = yield* seed;
      yield* store.assert(HeldBy, account("a-4"), sam);
      expect(yield* store.values(HeldBy, account("a-4"))).toEqual([sam]);
    }).pipe(Effect.provide(storeOf(Bank))),

  "a functional property of a computed class keeps one value": (storeOf) => {
    // Its domain has no table of its own, so its values are kept as pairs.
    const Limit = Ontology.Property("Limit", Overdrawn, Cents).pipe(Ontology.functional);
    const Limits = Ontology.Graph("Limits", {
      namespace: terms.namespace,
      classes: terms.classes,
      properties: [...terms.properties, Limit],
    });
    return Effect.gen(function* () {
      const store = yield* Limits.Store;
      yield* store.assert(Balance, account("a-2"), -20);
      yield* store.assert(Limit, account("a-2"), 100);
      yield* store.assert(Limit, account("a-2"), 250);
      expect(yield* store.values(Limit, account("a-2"))).toEqual([250]);
    }).pipe(Effect.provide(storeOf(Limits)));
  },

  "answers not, only and max over what is known": (storeOf) =>
    Effect.gen(function* () {
      const store = yield* seed;
      // a-3 has no balance: it is not overdrawn, and every balance it has is non-negative.
      const fine = Ontology.and(Account, Ontology.not(Overdrawn));
      expect(sorted(yield* store.members(fine))).toEqual(["a-1", "a-3"]);
      const noBalance = Ontology.and(Account, Ontology.max(Balance, 0));
      expect(sorted(yield* store.members(noBalance))).toEqual(["a-3"]);
      expect(sorted(yield* store.members(Ontology.only(Balance, Negative)))).toEqual([
        "a-2",
        "a-3",
        "a-4",
      ]);
    }).pipe(Effect.provide(storeOf(Bank))),

  "an expression that names no individual cannot be listed": (storeOf) =>
    Effect.gen(function* () {
      const store = yield* seed;
      const error = yield* store.members(Ontology.not(Overdrawn)).pipe(Effect.flip);
      expect(error._tag).toBe("NotListable");
      expect(yield* store.has(Ontology.not(Overdrawn), account("a-1"))).toBe(true);
    }).pipe(Effect.provide(storeOf(Bank))),

  "symmetric and transitive properties imply their pairs": (storeOf) => {
    const Issue = {
      kind: "Aggregate",
      aggregateName: "Issue",
      definition: { id: Schema.String },
    } as const;
    const DuplicateOf = Ontology.Property("DuplicateOf", Issue, Issue).pipe(
      Ontology.symmetric,
      Ontology.transitive,
    );
    const Labeled = Ontology.Property("Labeled", Issue, Schema.Literals(["bug", "feature"]));
    const Unlabeled = Ontology.Class("Unlabeled").pipe(
      Ontology.equivalentTo(
        Ontology.and(
          Issue,
          Ontology.not(Ontology.some(Labeled, Schema.Literals(["bug", "feature"]))),
        ),
      ),
    );
    const Board = Ontology.Graph("Board", {
      classes: [Unlabeled],
      properties: [DuplicateOf, Labeled],
    });
    return Effect.gen(function* () {
      const store = yield* Board.Store;
      yield* store.assert(DuplicateOf, "12", "7");
      yield* store.assert(DuplicateOf, "7", "3");
      yield* store.assert(Labeled, "3", "bug");
      expect(sorted(yield* store.values(DuplicateOf, "12"))).toEqual(["12", "3", "7"]);
      expect(sorted(yield* store.values(DuplicateOf, "3"))).toEqual(["12", "3", "7"]);
      expect(sorted(yield* store.members(Unlabeled))).toEqual(["12", "7"]);
    }).pipe(Effect.provide(storeOf(Board)));
  },

  "reports what breaks the ontology's rules": (storeOf) =>
    Effect.gen(function* () {
      const store = yield* seed;
      expect(yield* store.violations).toEqual([]);
      // A savings account must have one holder and no negative balance.
      yield* store.declare(SavingsAccount, account("a-2"));
      yield* store.declare(SavingsAccount, account("s-9"));
      yield* store.declare(CheckingAccount, account("a-2"));
      const found = (yield* store.violations).map(
        ({ term, rule, individual, detail }) =>
          `${term} ${rule} ${String(individual)}: ${detail.map((d) => (Ontology.isClass(d) ? Ontology.toManchester(d) : String(d))).join(", ")}`,
      );
      expect(found.sort()).toEqual([
        "SavingsAccount DisjointClasses a-2: CheckingAccount",
        "SavingsAccount SubClassOf a-2: Balance only integer[>= 0]",
        "SavingsAccount SubClassOf s-9: HeldBy exactly 1 Customer",
      ]);
    }).pipe(Effect.provide(storeOf(Bank))),
};

/** An event with a field of each kind a view gives a column. */
export class MoneyMoved extends Domain.Event("MoneyMoved", {
  amount: Cents,
  ratio: Schema.Number,
  note: Schema.String,
  flagged: Schema.Boolean,
}) {}

/**
 * What every engine that reads a lake answers of an event kept in it: the
 * event's view has a column per field, of the field's type. `query` runs a
 * statement written for `dialect`; `table` is the lake's table, which the
 * lake's own views were made over.
 */
export const eventCase = (
  dialect: Dialect,
  query: (sql: string) => Effect.Effect<ReadonlyArray<Record<string, unknown>>, unknown>,
  options: { readonly table?: string; readonly schema?: string } = {},
) =>
  Effect.gen(function* () {
    const table = options.table ?? "facts";
    const run = (sql: string) => query(render(sql, dialect, options.schema));
    const events = [{ events: [MoneyMoved] }];
    for (const statement of Lake.ddl(Bank, dialect, { table, events, schema: options.schema })) {
      yield* query(statement);
    }
    const payload = JSON.stringify({ amount: -20, ratio: 0.5, note: "it's rent", flagged: true });
    yield* run(
      `INSERT INTO "${table}" ("term", "subject", "op", "text", "seq", "at") ` +
        `VALUES ('MoneyMoved', 'a-1', 'event', '${payload.replaceAll("'", "''")}', 7, 1000)`,
    );
    const [row] = yield* run(
      `SELECT "subject", "seq", "amount", "ratio", "note", "flagged" FROM "money_moved"`,
    );
    expect({
      subject: row?.subject,
      seq: Number(row?.seq),
      amount: Number(row?.amount),
      ratio: Number(row?.ratio),
      note: row?.note,
      flagged: row?.flagged === true || row?.flagged === 1 || row?.flagged === "true",
    }).toEqual({
      subject: "a-1",
      seq: 7,
      amount: -20,
      ratio: 0.5,
      note: "it's rent",
      flagged: true,
    });
  });

import * as Ontology from "@alchemy.run/ontology";
import { describe, expect, it } from "@alchemy.run/test";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import {
  Account,
  account,
  Balance,
  Bank,
  CheckingAccount,
  Customer,
  customer,
  type CustomerId,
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

const sam = customer("sam");
const kim = customer("kim");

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

const sorted = <A>(items: ReadonlyArray<A>) => [...items].map(String).sort();

describe("Ontology store", { tags: ["unit"] }, () => {
  it.effect("computes a defined class from its expression", () =>
    Effect.gen(function* () {
      const store = yield* seed;
      expect(sorted(yield* store.members(Overdrawn))).toEqual(["a-2", "a-4"]);
      expect(yield* store.has(Overdrawn, account("a-1"))).toBe(false);
      // Membership follows the facts.
      yield* store.assert(Balance, account("a-2"), 10);
      expect(sorted(yield* store.members(Overdrawn))).toEqual(["a-4"]);
    }).pipe(Effect.provide(Ontology.MemoryStore(Bank))),
  );

  it.effect("counts over an inverse property", () =>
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
    }).pipe(Effect.provide(Ontology.MemoryStore(Bank))),
  );

  it.effect("derives a property from a chain", () =>
    Effect.gen(function* () {
      const store = yield* seed;
      expect(yield* store.values(SentBy, transfer("t-1"))).toEqual([sam]);
      expect(yield* store.subjects(SentBy, sam)).toEqual([transfer("t-1")]);
      // An expression nobody named, composed where it is asked.
      const sentByPremium = Ontology.and(Transfer, Ontology.some(SentBy, PremiumCustomer));
      expect(yield* store.members(sentByPremium)).toEqual([transfer("t-1")]);
    }).pipe(Effect.provide(Ontology.MemoryStore(Bank))),
  );

  it.effect("the subject of a property is of its domain, and its value of its range", () =>
    Effect.gen(function* () {
      const store = yield* seed;
      expect(sorted(yield* store.members(Ontology.toClass(Account)))).toEqual([
        "a-1",
        "a-2",
        "a-3",
        "a-4",
      ]);
      expect(sorted(yield* store.members(Ontology.toClass(Customer)))).toEqual(["kim", "sam"]);
    }).pipe(Effect.provide(Ontology.MemoryStore(Bank))),
  );

  it.effect("a functional property keeps one value; another keeps each", () =>
    Effect.gen(function* () {
      const store = yield* seed;
      yield* store.assert(HeldBy, account("a-4"), sam);
      expect(yield* store.values(HeldBy, account("a-4"))).toEqual([sam]);
    }).pipe(Effect.provide(Ontology.MemoryStore(Bank))),
  );

  it.effect("answers not, only and max over what is known", () =>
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
    }).pipe(Effect.provide(Ontology.MemoryStore(Bank))),
  );

  it.effect("an expression that names no individual cannot be listed", () =>
    Effect.gen(function* () {
      const store = yield* seed;
      const error = yield* store.members(Ontology.not(Overdrawn)).pipe(Effect.flip);
      expect(error._tag).toBe("NotListable");
      expect(yield* store.has(Ontology.not(Overdrawn), account("a-1"))).toBe(true);
    }).pipe(Effect.provide(Ontology.MemoryStore(Bank))),
  );

  it.effect("symmetric and transitive properties imply their pairs", () => {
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
    const Board = Ontology.make("Board", {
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
    }).pipe(Effect.provide(Ontology.MemoryStore(Board)));
  });

  it.effect("reports what breaks the ontology's rules", () =>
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
    }).pipe(Effect.provide(Ontology.MemoryStore(Bank))),
  );
});

// ------------------------------------------------------------ who may read

type Actor =
  | { readonly _tag: "Customer"; readonly customerId: CustomerId }
  | { readonly _tag: "Agent" };
class CurrentActor extends Context.Service<CurrentActor, Actor>()("Test/CurrentActor") {}

/** A customer reads what they hold, and themselves; an agent reads anything. */
const Guarded = Ontology.make("GuardedBank", {
  ...terms,
  readable: [
    Ontology.readable(
      Account,
      Effect.gen(function* () {
        const actor = yield* CurrentActor;
        return actor._tag === "Customer" ? Ontology.value(HeldBy, actor.customerId) : Account;
      }),
    ),
    Ontology.readable(
      Customer,
      Effect.gen(function* () {
        const actor = yield* CurrentActor;
        return actor._tag === "Customer" ? Ontology.oneOf(actor.customerId) : Customer;
      }),
    ),
  ],
});

const as = (actor: Actor) =>
  Layer.mergeAll(Ontology.MemoryStore(Guarded), Layer.succeed(CurrentActor, actor));

const seedGuarded = Effect.gen(function* () {
  const store = yield* Guarded.Store;
  yield* store.assert(HeldBy, account("a-1"), sam);
  yield* store.assert(HeldBy, account("a-2"), sam);
  yield* store.assert(HeldBy, account("a-4"), kim);
  yield* store.assert(Balance, account("a-2"), -20);
  yield* store.assert(Balance, account("a-4"), -5);
  yield* store.assert(TransferFrom, transfer("t-1"), account("a-2"));
});

describe("Ontology reads on behalf of a caller", { tags: ["unit"] }, () => {
  it.effect("a set holds only what the caller may read", () =>
    Effect.gen(function* () {
      yield* seedGuarded;
      expect(yield* Ontology.members(Overdrawn, Guarded)).toEqual([account("a-2")]);
      expect(yield* Overdrawn.pipe(Ontology.members(Guarded))).toEqual([account("a-2")]);
    }).pipe(Effect.provide(as({ _tag: "Customer", customerId: sam }))),
  );

  it.effect("the same read gives an agent everything", () =>
    Effect.gen(function* () {
      yield* seedGuarded;
      expect(sorted(yield* Ontology.members(Overdrawn, Guarded))).toEqual(["a-2", "a-4"]);
    }).pipe(Effect.provide(as({ _tag: "Agent" }))),
  );

  it.effect("asking about someone else's thing is refused, not answered no", () =>
    Effect.gen(function* () {
      yield* seedGuarded;
      expect(yield* Ontology.has(Overdrawn, account("a-2"), Guarded)).toBe(true);
      const refused = yield* Ontology.has(Overdrawn, account("a-4"), Guarded).pipe(Effect.flip);
      expect(refused).toMatchObject({ _tag: "NotReadable", kind: "Account" });
      const values = yield* Ontology.values(HeldBy, account("a-4"), Guarded).pipe(Effect.flip);
      expect(values._tag).toBe("NotReadable");
    }).pipe(Effect.provide(as({ _tag: "Customer", customerId: sam }))),
  );

  it.effect("following a property returns only what may be read at the other end", () =>
    Effect.gen(function* () {
      yield* seedGuarded;
      expect(yield* Ontology.values(HeldBy, account("a-1"), Guarded)).toEqual([sam]);
      expect(sorted(yield* Ontology.subjects(HeldBy, sam, Guarded))).toEqual(["a-1", "a-2"]);
      // Kim's accounts are not Sam's to list.
      expect(yield* Ontology.subjects(HeldBy, kim, Guarded)).toEqual([]);
      expect(yield* Ontology.values(Balance, account("a-2"), Guarded)).toEqual([-20]);
    }).pipe(Effect.provide(as({ _tag: "Customer", customerId: sam }))),
  );

  it.effect("a kind with no rule is read by nobody", () =>
    Effect.gen(function* () {
      yield* seedGuarded;
      const refused = yield* Ontology.members(Transfer, Guarded).pipe(Effect.flip);
      expect(refused).toMatchObject({ _tag: "NotReadable", kind: "Transfer" });
      // The store's own reads are the system's: no rule applies.
      const store = yield* Guarded.Store;
      expect(yield* store.members(Ontology.toClass(Transfer))).toEqual([transfer("t-1")]);
    }).pipe(Effect.provide(as({ _tag: "Agent" }))),
  );
});

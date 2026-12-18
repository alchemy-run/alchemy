import * as Ontology from "@alchemy.run/ontology";
import * as Lake from "@alchemy.run/ontology/Lake";
import * as OntologySql from "@alchemy.run/ontology/Sql";
import { describe, expect, it } from "@alchemy.run/test";
import { LibsqlClient } from "@effect/sql-libsql";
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
import { kim, sam, sorted, type StoreOf, storeCases } from "./storeCases.ts";

/** A SQLite database of its own for each case, in memory. */
const sqlite: StoreOf = (ontology) =>
  OntologySql.Store(ontology).pipe(Layer.provide(LibsqlClient.layer({ url: ":memory:" })));

/** The same, with every statement kept as a row and the tables as views over them. */
const lake: StoreOf = (ontology) =>
  Lake.Store(ontology).pipe(Layer.provide(LibsqlClient.layer({ url: ":memory:" })));

describe("Ontology store", { tags: ["unit"] }, () => {
  describe("in memory", () => {
    for (const [name, run] of Object.entries(storeCases)) {
      it.effect(name, () => run(Ontology.MemoryStore));
    }
  });

  describe("in SQLite", () => {
    for (const [name, run] of Object.entries(storeCases)) {
      it.effect(name, () => run(sqlite));
    }
  });

  describe("in a lake's layout", () => {
    for (const [name, run] of Object.entries(storeCases)) {
      it.effect(name, () => run(lake));
    }
  });
});

// ------------------------------------------------------------ who may read

type Actor =
  | { readonly _tag: "Customer"; readonly customerId: CustomerId }
  | { readonly _tag: "Agent" };
class CurrentActor extends Context.Service<CurrentActor, Actor>()("Test/CurrentActor") {}

/** A customer reads what they hold, and themselves; an agent reads anything. */
class Guarded extends Ontology.Graph("GuardedBank", {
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
}) {}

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
      // Kim is not Sam's to ask about.
      const refused = yield* Ontology.subjects(HeldBy, kim, Guarded).pipe(Effect.flip);
      expect(refused).toMatchObject({ _tag: "NotReadable", kind: "Customer" });
      expect(yield* Ontology.values(Balance, account("a-2"), Guarded)).toEqual([-20]);
    }).pipe(Effect.provide(as({ _tag: "Customer", customerId: sam }))),
  );

  it.effect("a value the caller may not read is not theirs to look subjects up by", () => {
    // Anyone reads any account; a customer reads only themselves.
    class Open extends Ontology.Graph("OpenBank", {
      ...terms,
      readable: [
        Ontology.readable(Account, Effect.succeed(Account)),
        Ontology.readable(
          Customer,
          Effect.gen(function* () {
            const actor = yield* CurrentActor;
            return actor._tag === "Customer" ? Ontology.oneOf(actor.customerId) : Customer;
          }),
        ),
      ],
    }) {}
    return Effect.gen(function* () {
      const store = yield* Open.Store;
      yield* store.assert(HeldBy, account("a-1"), sam);
      yield* store.assert(HeldBy, account("a-4"), kim);
      // Sam may read a-4, and is not told who holds it, by either end.
      expect(yield* Ontology.values(HeldBy, account("a-4"), Open)).toEqual([]);
      const refused = yield* Ontology.subjects(HeldBy, kim, Open).pipe(Effect.flip);
      expect(refused).toMatchObject({ _tag: "NotReadable", kind: "Customer" });
      expect(yield* Ontology.subjects(HeldBy, sam, Open)).toEqual([account("a-1")]);
    }).pipe(
      Effect.provide(
        Layer.mergeAll(
          Ontology.MemoryStore(Open),
          Layer.succeed(CurrentActor, { _tag: "Customer", customerId: sam }),
        ),
      ),
    );
  });

  it.effect("following a property asks the store once, however many it finds", () => {
    const asked = { has: 0, hasEach: 0, members: 0 };
    const Counting = Layer.effect(
      Guarded.Store,
      Effect.map(Guarded.Store, (store) => ({
        ...store,
        has: (...args: Parameters<typeof store.has>) => {
          asked.has++;
          return store.has(...args);
        },
        hasEach: (...args: Parameters<typeof store.hasEach>) => {
          asked.hasEach++;
          return store.hasEach(...args);
        },
        members: (...args: Parameters<typeof store.members>) => {
          asked.members++;
          return store.members(...args);
        },
      })),
    ).pipe(Layer.provide(Ontology.MemoryStore(Guarded)));
    return Effect.gen(function* () {
      const store = yield* Guarded.Store;
      for (const id of ["a-1", "a-2", "a-3", "a-5", "a-6"]) {
        yield* store.assert(HeldBy, account(id), sam);
      }
      expect(yield* Ontology.subjects(HeldBy, sam, Guarded)).toHaveLength(5);
      // One read for the five: whether sam may be read is part of it.
      expect(asked).toEqual({ has: 0, hasEach: 0, members: 1 });
      asked.has = asked.hasEach = asked.members = 0;
      expect(yield* Ontology.values(HeldBy, account("a-1"), Guarded)).toEqual([sam]);
      expect(asked).toEqual({ has: 0, hasEach: 0, members: 1 });
      asked.has = asked.hasEach = asked.members = 0;
      expect(yield* Ontology.has(Overdrawn, account("a-1"), Guarded)).toBe(false);
      // One read says no and that it may be read, so no is never what "not yours" looks like.
      expect(asked).toEqual({ has: 0, hasEach: 1, members: 0 });
      yield* store.assert(Balance, account("a-1"), -5);
      asked.has = asked.hasEach = asked.members = 0;
      expect(yield* Ontology.has(Overdrawn, account("a-1"), Guarded)).toBe(true);
      expect(asked).toEqual({ has: 0, hasEach: 1, members: 0 });
      const refused = yield* Ontology.has(Overdrawn, account("a-4"), Guarded).pipe(Effect.flip);
      expect(refused).toMatchObject({ _tag: "NotReadable", kind: "Account" });
    }).pipe(
      Effect.provide(
        Layer.mergeAll(
          Counting,
          Layer.succeed(CurrentActor, { _tag: "Customer", customerId: sam }),
        ),
      ),
    );
  });

  it.effect("many subjects are read at once, without what the caller may not read", () =>
    Effect.gen(function* () {
      yield* seedGuarded;
      const all = [account("a-1"), account("a-2"), account("a-4")];
      // Kim's account has no pair, and nothing says why.
      expect(yield* Ontology.pairs(Balance, all, Guarded)).toEqual([[account("a-2"), -20]]);
      expect(yield* Balance.pipe(Ontology.pairs(all, Guarded))).toEqual([[account("a-2"), -20]]);
      expect(
        (yield* Ontology.pairs(HeldBy, all, Guarded)).map(([subject, value]) => [subject, value]),
      ).toEqual([
        [account("a-1"), sam],
        [account("a-2"), sam],
      ]);
      // Sam is read; the accounts someone else holds are not listed with him.
      expect(yield* Ontology.pairs(Ontology.inverse(HeldBy), [sam, kim], Guarded)).toEqual([
        [sam, account("a-1")],
        [sam, account("a-2")],
      ]);
      const refused = yield* Ontology.pairs(SentBy, [transfer("t-1")], Guarded).pipe(Effect.flip);
      expect(refused).toMatchObject({ _tag: "NotReadable", kind: "Transfer" });
    }).pipe(Effect.provide(as({ _tag: "Customer", customerId: sam }))),
  );

  it.effect("many subjects are read with as many reads as there are kinds, not subjects", () => {
    const asked = { has: 0, members: 0, pairs: 0, values: 0 };
    const Counting = Layer.effect(
      Guarded.Store,
      Effect.map(Guarded.Store, (store) => ({
        ...store,
        has: (...args: Parameters<typeof store.has>) => {
          asked.has++;
          return store.has(...args);
        },
        members: (...args: Parameters<typeof store.members>) => {
          asked.members++;
          return store.members(...args);
        },
        pairs: (...args: Parameters<typeof store.pairs>) => {
          asked.pairs++;
          return store.pairs(...args);
        },
        values: (...args: Parameters<typeof store.values>) => {
          asked.values++;
          return store.values(...args);
        },
      })),
    ).pipe(Layer.provide(Ontology.MemoryStore(Guarded)));
    return Effect.gen(function* () {
      const store = yield* Guarded.Store;
      const accounts = Array.from({ length: 50 }, (_, i) => account(`a-${i}`));
      for (const one of accounts) {
        yield* store.assert(HeldBy, one, sam);
        yield* store.assert(Balance, one, 1);
      }
      expect(yield* Ontology.pairs(Balance, accounts, Guarded)).toHaveLength(50);
      expect(asked).toEqual({ has: 0, members: 1, pairs: 1, values: 0 });
      asked.members = asked.pairs = 0;
      expect(yield* Ontology.pairs(HeldBy, accounts, Guarded)).toHaveLength(50);
      expect(asked).toEqual({ has: 0, members: 2, pairs: 1, values: 0 });
    }).pipe(
      Effect.provide(
        Layer.mergeAll(
          Counting,
          Layer.succeed(CurrentActor, { _tag: "Customer", customerId: sam }),
        ),
      ),
    );
  });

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

/**
 * A benchmark of an ontology's SQL store on Postgres: how long its writes
 * and reads take, and how many statements each sends.
 *
 * ```sh
 * docker run -d -e POSTGRES_PASSWORD=ontology -p 127.0.0.1::5432 postgres:17-alpine \
 *   -c shared_preload_libraries=pg_stat_statements
 * bun packages/integration-tests/test/Ontology/bench.ts postgres://postgres:ontology@127.0.0.1:<port>/postgres
 * ```
 *
 * A second argument scales the facts (1 is 20,000 accounts); a third is a
 * file the results are written to as JSON.
 */
import * as Ontology from "@alchemy.run/ontology";
import * as OntologySql from "@alchemy.run/ontology/Sql";
import { PgClient } from "@effect/sql-pg";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import { SqlClient } from "effect/sql/SqlClient";
import {
  Account,
  account,
  Balance,
  Customer,
  customer,
  type CustomerId,
  HeldBy,
  Overdrawn,
  PremiumCustomer,
  SentBy,
  terms,
  transfer,
  TransferFrom,
} from "./bank.ts";

const [url = "", scaleText = "1", out] = process.argv.slice(2);
const scale = Number(scaleText);
const ACCOUNTS = Math.round(20_000 * scale);
const CUSTOMERS = Math.round(2_000 * scale);
const TRANSFERS = Math.round(5_000 * scale);
/** How many events a projection is handed at once. */
const BATCH = 200;

class CurrentActor extends Context.Service<
  CurrentActor,
  { readonly customerId: CustomerId } | undefined
>()("Bench/CurrentActor") {}

/** A customer reads what they hold, and themselves. */
class Bank extends Ontology.Graph("Bank", {
  ...terms,
  readable: [
    Ontology.readable(
      Account,
      Effect.map(Effect.service(CurrentActor), (actor) =>
        actor === undefined ? Account : Ontology.value(HeldBy, actor.customerId),
      ),
    ),
    Ontology.readable(
      Customer,
      Effect.map(Effect.service(CurrentActor), (actor) =>
        actor === undefined ? Customer : Ontology.oneOf(actor.customerId),
      ),
    ),
  ],
}) {}

type Store = Ontology.Store;
type Op = readonly [property: Parameters<Store["assert"]>[0], subject: unknown, value: unknown];

/** The writes of a batch of events, as a projection hands them to its store. */
const write = (store: Store, ops: ReadonlyArray<Op>) =>
  store.apply(
    ops.map(([property, subject, value]) => ({ _tag: "Assert", property, subject, value })),
  );

const chunked = <A>(items: ReadonlyArray<A>, size: number): ReadonlyArray<ReadonlyArray<A>> =>
  Array.from({ length: Math.ceil(items.length / size) }, (_, i) =>
    items.slice(i * size, (i + 1) * size),
  );

interface Result {
  readonly name: string;
  readonly calls: number;
  readonly ms: number;
  readonly perCall: number;
  readonly statements: number;
  readonly distinct: number;
}

const bench = Effect.gen(function* () {
  const sql = yield* SqlClient;
  const store = yield* Bank.Store;
  yield* sql.unsafe(`CREATE EXTENSION IF NOT EXISTS pg_stat_statements`);
  const results: Array<Result> = [];

  /** Time `calls` runs of an effect, and count the statements Postgres saw. */
  const measure = Effect.fn(function* <E, R>(
    name: string,
    calls: number,
    run: (i: number) => Effect.Effect<unknown, E, R>,
  ) {
    yield* sql.unsafe(`SELECT pg_stat_statements_reset()`);
    const start = performance.now();
    for (let i = 0; i < calls; i++) yield* run(i);
    const ms = performance.now() - start;
    const [seen] = yield* sql.unsafe<{ calls: string; distinct: string }>(
      `SELECT COALESCE(SUM(calls), 0) AS calls, COUNT(*) AS distinct FROM pg_stat_statements
       WHERE query NOT LIKE '%pg_stat_statements%' AND query NOT IN ('BEGIN', 'COMMIT')`,
    );
    const result: Result = {
      name,
      calls,
      ms: Math.round(ms),
      perCall: Math.round((ms / calls) * 1000) / 1000,
      statements: Number(seen?.calls ?? 0),
      distinct: Number(seen?.distinct ?? 0),
    };
    results.push(result);
    yield* Effect.sync(() =>
      console.log(
        `${name.padEnd(46)} ${String(result.ms).padStart(7)} ms  ${String(result.perCall).padStart(9)} ms/call  ${String(result.statements).padStart(7)} statements  ${String(result.distinct).padStart(5)} distinct`,
      ),
    );
  });

  const a = (i: number) => account(`a-${i % ACCOUNTS}`);
  const c = (i: number) => customer(`c-${i % CUSTOMERS}`);
  const t = (i: number) => transfer(`t-${i % TRANSFERS}`);
  const as = (i: number) => Effect.provideService(CurrentActor, { customerId: c(i) });

  // ------------------------------------------------------------------ writes
  // Each account's opening: who holds it, and its balance. Every fifth is overdrawn.
  const opened = Array.from({ length: ACCOUNTS }, (_, i): ReadonlyArray<Op> => [
    [HeldBy, a(i), c(i)],
    [Balance, a(i), i % 5 === 0 ? -(i % 97) - 1 : i % 1000],
  ]);
  const openings = chunked(opened, BATCH).map((events) => events.flat());
  yield* measure("write: replay account events", openings.length, (i) =>
    write(store, openings[i]!),
  );
  const sent = chunked(
    Array.from({ length: TRANSFERS }, (_, i): Op => [TransferFrom, t(i), a(i * 7)]),
    BATCH,
  );
  yield* measure("write: replay transfer events", sent.length, (i) => write(store, sent[i]!));
  // The same account moves many times within a batch.
  const moved = chunked(
    Array.from({ length: 5_000 }, (_, i): Op => [Balance, a(i % 50), i]),
    BATCH,
  );
  yield* measure("write: replay a hot account's events", moved.length, (i) =>
    write(store, moved[i]!),
  );
  yield* measure("write: one event at a time", 1_000, (i) =>
    store.assert(Balance, a(i + 100), i % 1000),
  );
  yield* sql.unsafe(`ANALYZE`);

  // ------------------------------------------------------------------- reads
  yield* measure("read: has(Overdrawn, account)", 1_000, (i) => store.has(Overdrawn, a(i * 13)));
  yield* measure("read: values(HeldBy, account)", 1_000, (i) => store.values(HeldBy, a(i * 13)));
  yield* measure("read: values(inverse(HeldBy), customer)", 1_000, (i) =>
    store.values(Ontology.inverse(HeldBy), c(i * 3)),
  );
  yield* measure("read: values(SentBy, transfer), derived", 500, (i) =>
    store.values(SentBy, t(i * 3)),
  );
  yield* measure("read: members(Account and HeldBy value)", 1_000, (i) =>
    store.members(Ontology.and(Account, Ontology.value(HeldBy, c(i * 3)))),
  );
  yield* measure("read: members(Overdrawn)", 20, () => store.members(Overdrawn));
  yield* measure("read: members(PremiumCustomer)", 20, () => store.members(PremiumCustomer));

  // ----------------------------------------------------------- guarded reads
  yield* measure("guarded: members(Overdrawn) as a customer", 500, (i) =>
    Ontology.members(Overdrawn, Bank).pipe(as(i * 3)),
  );
  yield* measure("guarded: has(Overdrawn, account) as its holder", 500, (i) =>
    Ontology.has(Overdrawn, a(i * 3), Bank).pipe(as(i * 3)),
  );
  yield* measure("guarded: values(HeldBy, account) as its holder", 500, (i) =>
    Ontology.values(HeldBy, a(i * 3), Bank).pipe(as(i * 3)),
  );
  yield* measure("guarded: subjects(HeldBy, customer) as them", 500, (i) =>
    Ontology.subjects(HeldBy, c(i * 3), Bank).pipe(as(i * 3)),
  );

  yield* measure("violations", 3, () => store.violations);
  return results;
});

const Postgres = PgClient.layer({ url: Redacted.make(url), maxConnections: 4 });

const program = Effect.gen(function* () {
  const sql = yield* SqlClient;
  yield* sql.unsafe(`DROP SCHEMA public CASCADE`);
  yield* sql.unsafe(`CREATE SCHEMA public`);
  const results = yield* bench.pipe(Effect.provide(OntologySql.Store(Bank)));
  if (out !== undefined) {
    yield* Effect.promise(() => Bun.write(out, JSON.stringify(results, null, 2)));
  }
}).pipe(Effect.provide(Postgres));

Effect.runPromise(program).then(
  () => process.exit(0),
  (error) => {
    console.error(error);
    process.exit(1);
  },
);

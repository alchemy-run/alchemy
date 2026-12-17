import * as Docker from "@alchemy.run/docker";
import * as Ontology from "@alchemy.run/ontology";
import * as Lake from "@alchemy.run/ontology/Lake";
import * as OntologySql from "@alchemy.run/ontology/Sql";
import { compile } from "@alchemy.run/ontology/SqlCompile";
import { describe, expect, it } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import { LibsqlClient } from "@effect/sql-libsql";
import { MysqlClient } from "@effect/sql-mysql2";
import { PgClient } from "@effect/sql-pg";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import { SqlClient } from "effect/sql/SqlClient";
import {
  Account,
  account,
  Balance,
  Bank,
  Cents,
  customer,
  HeldBy,
  Negative,
  Overdrawn,
} from "./bank.ts";
import { eventCase, sorted, storeCases } from "./storeCases.ts";

const { test } = Test.make({ providers: Docker.providers() });

const Sqlite = LibsqlClient.layer({ url: ":memory:" });

describe("Ontology in SQL", { tags: ["unit"] }, () => {
  it("lays an ontology out as tables, columns and views", () => {
    const statements = OntologySql.ddl(Bank, "postgres");
    expect(statements).toContain(
      `CREATE TABLE IF NOT EXISTS "account" ("id" TEXT NOT NULL, "_declared" INTEGER NOT NULL DEFAULT 0, "balance" BIGINT, "held_by" TEXT, PRIMARY KEY ("id"))`,
    );
    // A property that is not functional is a table of pairs.
    expect(statements.some((s) => s.startsWith(`CREATE TABLE IF NOT EXISTS "sent_by"`))).toBe(true);
    expect(statements.some((s) => s.startsWith(`CREATE OR REPLACE VIEW "overdrawn" AS`))).toBe(
      true,
    );
    expect(OntologySql.ddl(Bank, "sqlite")).toContain(
      `CREATE TABLE IF NOT EXISTS "account" ("id" TEXT NOT NULL, "_declared" INTEGER NOT NULL DEFAULT 0, "balance" INTEGER, "held_by" TEXT, PRIMARY KEY ("id"))`,
    );
  });

  it("lays a lake out for each warehouse it has a dialect for", () => {
    for (const dialect of ["trino", "clickhouse", "bigquery", "redshift", "snowflake"] as const) {
      const statements = Lake.ddl(Bank, dialect);
      expect(statements[0]).toContain("CREATE TABLE IF NOT EXISTS");
      expect(statements.some((s) => s.startsWith("CREATE OR REPLACE VIEW"))).toBe(true);
    }
    // BigQuery quotes a name with backticks, and names the kind of UNION.
    const bigquery = Lake.ddl(Bank, "bigquery").join("\n");
    expect(bigquery).toContain("CREATE OR REPLACE VIEW `overdrawn`");
    expect(bigquery).not.toMatch(/UNION (?!DISTINCT|ALL)/);
  });

  it("lays an ontology out as Spanner's tables and views", () => {
    const statements = OntologySql.ddl(Bank, "spanner");
    // The key is named after the columns, and no name starts with an underscore.
    expect(statements).toContain(
      "CREATE TABLE IF NOT EXISTS `account` (`id` STRING(MAX) NOT NULL, `declared_` INT64 NOT NULL DEFAULT (0), " +
        "`balance` INT64, `held_by` STRING(MAX)) PRIMARY KEY (`id`)",
    );
    // A view says whose rights it reads with, and names each column by its table.
    expect(statements).toContainEqual(
      expect.stringContaining(
        "CREATE OR REPLACE VIEW `overdrawn` SQL SECURITY INVOKER AS SELECT l",
      ),
    );
    // Its lake would be views over views, which pass what Spanner joins in one query.
    expect(Lake.layout(Bank, "spanner").problems.join()).toContain("SpannerStore");
  });

  it.effect("a computed class is a view anyone can query", () =>
    Effect.gen(function* () {
      const store = yield* Bank.Store;
      const sql = yield* SqlClient;
      yield* store.assert(HeldBy, account("a-1"), customer("sam"));
      yield* store.assert(Balance, account("a-1"), -20);
      yield* store.assert(Balance, account("a-2"), 5);
      const overdrawn = yield* sql.unsafe<{ id: string }>(`SELECT id FROM "overdrawn"`);
      expect(overdrawn.map((row) => row.id)).toEqual(["a-1"]);
      // The tables are plain: a join needs nothing of the ontology.
      const joined = yield* sql.unsafe<{ customer: string; balance: number }>(
        `SELECT a.held_by AS customer, a.balance AS balance FROM account a JOIN overdrawn o ON o.id = a.id`,
      );
      expect(joined.map((row) => [row.customer, row.balance])).toEqual([["sam", -20]]);
    }).pipe(Effect.provide(OntologySql.Store(Bank).pipe(Layer.provideMerge(Sqlite)))),
  );

  it.effect("a property added later is a column added to the table", () => {
    const Nickname = Ontology.Property("Nickname", Account, Schema.String).pipe(
      Ontology.functional,
    );
    const Before = Ontology.Graph("Bank", { properties: [Balance] });
    const After = Ontology.Graph("Bank", { properties: [Balance, Nickname] });
    return Effect.gen(function* () {
      yield* Effect.gen(function* () {
        const before = yield* Before.Store;
        yield* before.assert(Balance, account("a-1"), 40);
      }).pipe(Effect.provide(OntologySql.Store(Before)));
      yield* Effect.gen(function* () {
        const after = yield* After.Store;
        yield* after.assert(Nickname, account("a-1"), "rainy day");
        expect(yield* after.values(Balance, account("a-1"))).toEqual([40]);
        expect(yield* after.values(Nickname, account("a-1"))).toEqual(["rainy day"]);
      }).pipe(Effect.provide(OntologySql.Store(After)));
    }).pipe(Effect.provide(Sqlite));
  });

  it.effect("a property added later may be indexed, and read by a view", () => {
    // An object property's column is indexed, and a class over it is a view.
    const HeldByKim = Ontology.Class("HeldByKim").pipe(
      Ontology.equivalentTo(Ontology.and(Account, Ontology.value(HeldBy, customer("kim")))),
    );
    const Before = Ontology.Graph("Bank", { properties: [Balance] });
    const After = Ontology.Graph("Bank", { classes: [HeldByKim], properties: [Balance, HeldBy] });
    return Effect.gen(function* () {
      yield* Effect.gen(function* () {
        const before = yield* Before.Store;
        yield* before.assert(Balance, account("a-1"), 40);
      }).pipe(Effect.provide(OntologySql.Store(Before)));
      yield* Effect.gen(function* () {
        const after = yield* After.Store;
        yield* after.assert(HeldBy, account("a-1"), customer("kim"));
        expect(yield* after.members(HeldByKim)).toEqual([account("a-1")]);
      }).pipe(Effect.provide(OntologySql.Store(After)));
    }).pipe(Effect.provide(Sqlite));
  });

  it.effect("two properties that would be one column are refused, and named", () => {
    const UserId = Ontology.Property("userId", Account, Schema.String).pipe(Ontology.functional);
    const User_Id = Ontology.Property("user_id", Account, Schema.String).pipe(Ontology.functional);
    const Clash = Ontology.Graph("Clash", { properties: [UserId, User_Id] });
    return Effect.gen(function* () {
      const error = yield* Effect.flip(
        Layer.build(OntologySql.Store(Clash).pipe(Layer.provide(Sqlite))).pipe(Effect.scoped),
      );
      expect(error._tag).toBe("NotCompilable");
      expect(error.message).toContain(
        "userId and user_id would both be the column user_id of the table account",
      );
    });
  });

  it("lists a class from its most selective part", () => {
    const SamsAccounts = Ontology.and(Account, Ontology.value(HeldBy, customer("sam")));
    const query = OntologySql.select(Bank, SamsAccounts, "postgres")!;
    // The accounts sam holds are found by the indexed column, not by reading every account,
    // and are not asked again whether they are accounts: what holds is one.
    expect(query).toBe(
      `SELECT DISTINCT p0.subject AS id FROM (SELECT "id" AS subject, "held_by" AS value FROM "account" WHERE "held_by" IS NOT NULL) p0 WHERE p0.value = 'sam'`,
    );
  });

  it("lists what holds a value by reading the property's pairs once", () => {
    const balances = `(SELECT "id" AS subject, "balance" AS value FROM "account" WHERE "balance" IS NOT NULL)`;
    const held = `(SELECT "id" AS subject, "held_by" AS value FROM "account" WHERE "held_by" IS NOT NULL)`;
    // The values are filtered as they are read.
    expect(OntologySql.select(Bank, Ontology.some(Balance, Negative), "postgres")).toBe(
      `SELECT DISTINCT p0.subject AS id FROM ${balances} p0 WHERE (p0.value < 0)`,
    );
    // And counted as they are read: no subject is asked for its values again.
    expect(
      OntologySql.select(Bank, Ontology.min(Ontology.inverse(HeldBy), 3, Account), "postgres"),
    ).toBe(
      `SELECT p0.subject AS id FROM (SELECT value AS subject, subject AS value FROM ${held} s1) p0 GROUP BY p0.subject HAVING COUNT(DISTINCT p0.value) >= 3`,
    );
  });

  it.effect("many writes are one statement for each table they change", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient;
      const executor = OntologySql.executorOf(sql, "sqlite");
      const ran: Array<string> = [];
      const store = yield* OntologySql.make(
        compile(Bank, "sqlite"),
        {
          ...executor,
          run: (text, params) =>
            Effect.andThen(
              Effect.sync(() => ran.push(text)),
              executor.run(text, params),
            ),
        },
        true,
      );
      // The first read makes the tables.
      yield* store.values(Balance, account("a-0"));
      ran.length = 0;
      // A hundred accounts opened: who holds each, and its balance.
      yield* store.apply(
        Array.from(
          { length: 100 },
          (_, i) =>
            [
              {
                _tag: "Assert",
                property: HeldBy,
                subject: account(`a-${i}`),
                value: customer("sam"),
              },
              { _tag: "Assert", property: Balance, subject: account(`a-${i}`), value: i },
            ] as const,
        ).flat(),
      );
      expect(ran.length).toBe(1);
      expect((yield* store.members(Ontology.value(HeldBy, customer("sam")))).length).toBe(100);
      expect(yield* store.values(Balance, account("a-42"))).toEqual([42]);
    }).pipe(Effect.provide(Sqlite)),
  );

  it.effect("a lake takes many writes as one statement, each row after the one before", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient;
      const ran: Array<string> = [];
      const Engine = Layer.succeed(Lake.Engine, {
        dialect: "sqlite" as const,
        query: (text: string) => {
          ran.push(text);
          return sql
            .unsafe<Record<string, unknown>>(text)
            .pipe(Effect.mapError((cause) => new Ontology.StoreError({ message: text, cause })));
        },
      });
      yield* Effect.gen(function* () {
        const store = yield* Bank.Store;
        // The first read makes the table and the views.
        yield* store.values(Balance, account("a-0"));
        ran.length = 0;
        yield* store.apply(
          Array.from(
            { length: 100 },
            (_, i) =>
              [
                {
                  _tag: "Assert",
                  property: HeldBy,
                  subject: account(`a-${i}`),
                  value: customer("sam"),
                },
                { _tag: "Assert", property: Balance, subject: account(`a-${i}`), value: 0 },
                { _tag: "Assert", property: Balance, subject: account(`a-${i}`), value: i },
              ] as const,
          ).flat(),
        );
        expect(ran.length).toBe(1);
        expect((yield* store.members(Ontology.value(HeldBy, customer("sam")))).length).toBe(100);
        // The later of an account's two balances is the one it has.
        expect(yield* store.values(Balance, account("a-42"))).toEqual([42]);
        // What is written next follows it.
        yield* store.apply([
          { _tag: "Retract", property: Balance, subject: account("a-42") },
          { _tag: "Assert", property: Balance, subject: account("a-41"), value: -1 },
        ]);
        expect(yield* store.values(Balance, account("a-42"))).toEqual([]);
        expect(yield* store.values(Balance, account("a-41"))).toEqual([-1]);
      }).pipe(Effect.provide(Lake.EngineStore(Bank).pipe(Layer.provide(Engine))));
    }).pipe(Effect.provide(Sqlite)),
  );

  it.effect("on Postgres a statement's values are sent beside its text, which stays the same", () =>
    Effect.gen(function* () {
      const ran: Array<readonly [text: string, params: ReadonlyArray<unknown> | undefined]> = [];
      const store = yield* OntologySql.make(
        compile(Bank, "postgres"),
        {
          run: (text, params) =>
            Effect.as(
              Effect.sync(() => ran.push([text, params])),
              [],
            ),
          transaction: (effect) => effect,
          binds: 30_000,
        },
        false,
      );
      const asked = Effect.fn(function* (
        ask: (id: string) => Effect.Effect<unknown, unknown>,
        sent: (id: string) => string = (id) => id,
      ) {
        ran.length = 0;
        yield* ask("a-1");
        yield* ask("it's a-2");
        expect(ran[0]![0]).toBe(ran[1]![0]);
        expect(ran[0]![0]).not.toContain("a-1");
        expect(ran.map(([, params]) => params)).toEqual([[sent("a-1")], [sent("it's a-2")]]);
      });
      yield* asked((id) => store.has(Overdrawn, account(id)));
      yield* asked((id) => store.values(HeldBy, account(id)));
      yield* asked((id) => store.subjects(HeldBy, customer(id)));
      yield* asked((id) => store.members(Ontology.value(HeldBy, customer(id))));
      // A write's values are sent as an array a column, which is one value however many rows.
      yield* asked(
        (id) => store.retract(HeldBy, account(id)),
        (id) => `{"${id}"}`,
      );
      // A value is cast to its column's type, whatever a driver would send it as.
      const upsert = `INSERT INTO "account" ("id", "balance") SELECT * FROM unnest(CAST($1 AS TEXT[]), CAST($2 AS BIGINT[])) ON CONFLICT ("id") DO UPDATE SET "balance" = excluded."balance"`;
      ran.length = 0;
      yield* store.assert(Balance, account("a-1"), -20);
      expect(ran).toEqual([[upsert, [`{"a-1"}`, `{"-20"}`]]]);
      // Many rows are the same statement, so the database that planned it for one plans no other.
      ran.length = 0;
      yield* store.apply([
        { _tag: "Assert", property: Balance, subject: account(`a "quoted" \\ one`), value: 1 },
        { _tag: "Assert", property: Balance, subject: account("a-2"), value: 2 },
        { _tag: "Assert", property: Balance, subject: account("a-3"), value: 3 },
      ]);
      expect(ran).toEqual([[upsert, [`{"a \\"quoted\\" \\\\ one","a-2","a-3"}`, `{"1","2","3"}`]]]);
      // Many subjects are read with one statement, whose text is the same for any number.
      ran.length = 0;
      yield* store.pairs(Balance, [account("a-1")]);
      yield* store.pairs(Balance, [account("a-1"), account("a-2"), account("a-3")]);
      expect(ran[0]![0]).toBe(ran[1]![0]);
      expect(ran.map(([, params]) => params)).toEqual([[`{"a-1"}`], [`{"a-1","a-2","a-3"}`]]);
      // Several classes are asked of an individual with one statement.
      ran.length = 0;
      yield* store.hasEach([Overdrawn, Ontology.toClass(Account)], account("a-1"));
      expect(ran.length).toBe(1);
      expect(ran[0]![1]).toEqual(["a-1"]);
      // What a class is defined by is part of its text: only what is asked about is sent.
      ran.length = 0;
      yield* store.has(Overdrawn, account("a-1"));
      expect(ran[0]![0]).toContain("< 0");
    }),
  );

  it.effect(
    "on SQLite a read's values are sent beside its text, up to as many as a database takes",
    () =>
      Effect.gen(function* () {
        const sql = yield* SqlClient;
        const executor = OntologySql.executorOf(sql, "sqlite");
        const ran: Array<readonly [text: string, params: ReadonlyArray<unknown> | undefined]> = [];
        const store = yield* OntologySql.make(
          compile(Bank, "sqlite"),
          {
            ...executor,
            run: (text, params) =>
              Effect.andThen(
                Effect.sync(() => ran.push([text, params])),
                executor.run(text, params),
              ),
          },
          true,
        );
        yield* store.assert(Balance, account("a-1"), -20);
        yield* store.assert(Balance, account("it's a-2"), 5);
        ran.length = 0;
        expect(yield* store.values(Balance, account("a-1"))).toEqual([-20]);
        expect(yield* store.values(Balance, account("it's a-2"))).toEqual([5]);
        expect(yield* store.has(Overdrawn, account("a-1"))).toBe(true);
        expect(ran[0]![0]).toBe(ran[1]![0]);
        expect(ran.map(([, params]) => params)).toEqual([["a-1"], ["it's a-2"], ["a-1"]]);
        // D1 and a Durable Object take a hundred values: past it they are written into the text.
        const many = Array.from({ length: 150 }, (_, i) => account(`a-${i}`));
        ran.length = 0;
        expect(yield* store.pairs(Balance, many)).toEqual([[account("a-1"), -20]]);
        expect(ran).toHaveLength(1);
        expect(ran[0]![1]).toBeUndefined();
        expect(ran[0]![0]).toContain("'a-149'");
      }).pipe(Effect.provide(Sqlite)),
  );

  it.effect("a check SQL cannot state fails the read, and names it", () => {
    const Even = Cents.check(
      Schema.makeFilter((n: number) => n % 2 === 0, { expected: "an even amount" }),
    );
    const EvenBalance = Ontology.Class("EvenBalance").pipe(
      Ontology.equivalentTo(Ontology.and(Account, Ontology.some(Balance, Even))),
    );
    const Odd = Ontology.Graph("Odd", { classes: [EvenBalance], properties: [Balance] });
    return Effect.gen(function* () {
      const store = yield* Odd.Store;
      const error = yield* store.members(EvenBalance).pipe(Effect.flip);
      expect(error._tag).toBe("StoreError");
      expect(String((error as { message: string }).message)).toContain("an even amount");
      expect(OntologySql.select(Odd, EvenBalance, "sqlite")).toBeUndefined();
    }).pipe(Effect.provide(OntologySql.Store(Odd).pipe(Layer.provide(Sqlite))));
  });
});

const PASSWORD = "ontology";

describe("Ontology in Postgres", { tags: ["provider:docker", "local"] }, () => {
  test.provider(
    "answers every store case as the in-memory store does",
    (stack) =>
      Effect.gen(function* () {
        yield* stack.destroy();
        const db = yield* stack.deploy(
          Docker.Container("Postgres", {
            image: "postgres:17-alpine",
            environment: { POSTGRES_PASSWORD: PASSWORD },
            ports: [{ external: 0, internal: 5432 }],
            start: true,
          }),
        );
        const Postgres = PgClient.layer({
          url: Redacted.make(
            `postgres://postgres:${PASSWORD}@127.0.0.1:${db.ports["5432/tcp"]}/postgres`,
          ),
          maxConnections: 2,
        });
        // The image restarts the server once while it initializes the database.
        yield* Effect.gen(function* () {
          const sql = yield* SqlClient;
          yield* sql`SELECT 1`;
        }).pipe(
          Effect.provide(Postgres),
          Effect.retry({ schedule: Schedule.spaced("1 second"), times: 60 }),
        );
        // Each case starts with no facts: an empty schema.
        const reset = Effect.gen(function* () {
          const sql = yield* SqlClient;
          yield* sql.unsafe(`DROP SCHEMA public CASCADE`);
          yield* sql.unsafe(`CREATE SCHEMA public`);
        }).pipe(Effect.provide(Postgres));
        const failed: Array<string> = [];
        for (const [name, run] of Object.entries(storeCases)) {
          yield* reset;
          const exit = yield* Effect.exit(
            run((ontology) => OntologySql.Store(ontology).pipe(Layer.provide(Postgres))),
          );
          if (exit._tag === "Failure") failed.push(`${name}: ${String(exit.cause)}`);
        }
        // And with every statement kept as a row, the tables being views over them.
        for (const [name, run] of Object.entries(storeCases)) {
          yield* reset;
          const exit = yield* Effect.exit(
            run((ontology) => Lake.Store(ontology).pipe(Layer.provide(Postgres))),
          );
          if (exit._tag === "Failure") failed.push(`lake, ${name}: ${String(exit.cause)}`);
        }
        expect(failed).toEqual([]);

        // A view, queried with nothing of the ontology.
        yield* reset;
        yield* Effect.gen(function* () {
          const store = yield* Bank.Store;
          const sql = yield* SqlClient;
          yield* store.assert(Balance, account("a-1"), -20);
          yield* store.assert(Balance, account("a-2"), 5);
          expect(
            sorted(
              (yield* sql.unsafe<{ id: string }>(`SELECT id FROM "overdrawn"`)).map((r) => r.id),
            ),
          ).toEqual(["a-1"]);
          expect(sorted(yield* store.members(Overdrawn))).toEqual(["a-1"]);
        }).pipe(Effect.provide(OntologySql.Store(Bank).pipe(Layer.provideMerge(Postgres))));

        // A BIGINT past what a number holds is refused, never read as another number.
        yield* reset;
        yield* Effect.gen(function* () {
          const store = yield* Bank.Store;
          const sql = yield* SqlClient;
          yield* store.assert(Balance, account("a-1"), 5);
          expect(yield* store.values(Balance, account("a-1"))).toEqual([5]);
          yield* sql.unsafe(`UPDATE "account" SET "balance" = 9007199254740993 WHERE "id" = 'a-1'`);
          const error = yield* store.values(Balance, account("a-1")).pipe(Effect.flip);
          expect(error.message).toContain("9007199254740993");
        }).pipe(Effect.provide(OntologySql.Store(Bank).pipe(Layer.provideMerge(Postgres))));

        // A property added to a table that exists is a column, then its index and views.
        yield* reset;
        yield* Effect.gen(function* () {
          const HeldByKim = Ontology.Class("HeldByKim").pipe(
            Ontology.equivalentTo(Ontology.and(Account, Ontology.value(HeldBy, customer("kim")))),
          );
          const Before = Ontology.Graph("Bank", { properties: [Balance] });
          const After = Ontology.Graph("Bank", {
            classes: [HeldByKim],
            properties: [Balance, HeldBy],
          });
          yield* Effect.gen(function* () {
            const before = yield* Before.Store;
            yield* before.assert(Balance, account("a-1"), 40);
          }).pipe(Effect.provide(OntologySql.Store(Before)));
          yield* Effect.gen(function* () {
            const after = yield* After.Store;
            yield* after.assert(HeldBy, account("a-1"), customer("kim"));
            expect(yield* after.members(HeldByKim)).toEqual([account("a-1")]);
          }).pipe(Effect.provide(OntologySql.Store(After)));
        }).pipe(Effect.provide(Postgres));

        // An event kept in the lake is a view with a column per field.
        yield* reset;
        yield* Effect.gen(function* () {
          const sql = yield* SqlClient;
          yield* eventCase("postgres", (statement) =>
            sql.unsafe<Record<string, unknown>>(statement),
          );
        }).pipe(Effect.provide(Postgres));
        yield* stack.destroy();
      }),
    { timeout: 240_000 },
  );
});

describe("Ontology in MySQL", { tags: ["provider:docker", "local"] }, () => {
  it("writes names and text as MySQL reads them", () => {
    const statements = OntologySql.ddl(Bank, "mysql");
    expect(statements).toContain(
      "CREATE TABLE IF NOT EXISTS `account` (`id` VARCHAR(255) CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_bin NOT NULL, " +
        "`_declared` INTEGER NOT NULL DEFAULT 0, `balance` BIGINT, " +
        "`held_by` VARCHAR(255) CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_bin, PRIMARY KEY (`id`), " +
        "INDEX `account_held_by` (`held_by`))",
    );
    expect(statements.some((s) => s.startsWith("CREATE INDEX"))).toBe(false);
  });

  test.provider(
    "answers every store case as the in-memory store does",
    (stack) =>
      Effect.gen(function* () {
        yield* stack.destroy();
        const db = yield* stack.deploy(
          Docker.Container("MySQL", {
            image: "mysql:8.4",
            environment: { MYSQL_ROOT_PASSWORD: PASSWORD, MYSQL_DATABASE: "ontology" },
            ports: [{ external: 0, internal: 3306 }],
            start: true,
          }),
        );
        const MySQL = MysqlClient.layer({
          url: Redacted.make(`mysql://root:${PASSWORD}@127.0.0.1:${db.ports["3306/tcp"]}/ontology`),
          maxConnections: 2,
        });
        // The image restarts the server once while it initializes the database.
        yield* Effect.gen(function* () {
          const sql = yield* SqlClient;
          yield* sql`SELECT 1`;
        }).pipe(
          Effect.provide(MySQL),
          Effect.retry({ schedule: Schedule.spaced("1 second"), times: 90 }),
        );
        // Each case starts with no facts: an empty database.
        const reset = Effect.gen(function* () {
          const sql = yield* SqlClient;
          yield* sql.unsafe("DROP DATABASE ontology");
          yield* sql.unsafe("CREATE DATABASE ontology");
        }).pipe(Effect.provide(MySQL));
        const failed: Array<string> = [];
        for (const [name, run] of Object.entries(storeCases)) {
          yield* reset;
          const exit = yield* Effect.exit(
            run((ontology) => OntologySql.Store(ontology).pipe(Layer.provide(MySQL))),
          );
          if (exit._tag === "Failure") failed.push(`${name}: ${String(exit.cause)}`);
        }
        // And with every statement kept as a row, the tables being views over them.
        for (const [name, run] of Object.entries(storeCases)) {
          yield* reset;
          const exit = yield* Effect.exit(
            run((ontology) => Lake.Store(ontology).pipe(Layer.provide(MySQL))),
          );
          if (exit._tag === "Failure") failed.push(`lake, ${name}: ${String(exit.cause)}`);
        }
        expect(failed).toEqual([]);

        // A view, queried with nothing of the ontology. Text keeps its case and its backslashes.
        yield* reset;
        yield* Effect.gen(function* () {
          const store = yield* Bank.Store;
          const sql = yield* SqlClient;
          yield* store.assert(Balance, account("a-1"), -20);
          yield* store.assert(Balance, account("A-1"), 5);
          yield* store.assert(Balance, account("a\\1"), -1);
          expect(
            sorted(
              (yield* sql.unsafe<{ id: string }>("SELECT id FROM `overdrawn`")).map((r) => r.id),
            ),
          ).toEqual(["a-1", "a\\1"]);
          expect(sorted(yield* store.members(Overdrawn))).toEqual(["a-1", "a\\1"]);
          expect(yield* store.values(Balance, account("A-1"))).toEqual([5]);
        }).pipe(Effect.provide(OntologySql.Store(Bank).pipe(Layer.provideMerge(MySQL))));

        // An event kept in the lake is a view with a column per field.
        yield* reset;
        yield* Effect.gen(function* () {
          const sql = yield* SqlClient;
          yield* eventCase("mysql", (statement) => sql.unsafe<Record<string, unknown>>(statement));
        }).pipe(Effect.provide(MySQL));
        yield* stack.destroy();
      }),
    { timeout: 300_000 },
  );
});

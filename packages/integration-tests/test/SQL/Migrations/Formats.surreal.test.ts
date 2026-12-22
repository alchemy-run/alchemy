import {
  classifyMigrationHistory,
  diffMigrations,
  MigrationError,
  quoteIdentifier,
  runMigrations,
  type SqlExecutor,
} from "@alchemy.run/sql/Migrations";
import { expect, layer } from "@alchemy.run/test";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import {
  surrealBin,
  SurrealServer,
  SurrealServerLive,
  type SurrealDatabase,
} from "./surreal-server.ts";

// Real processes and sockets: the live clock.
const describeLive = layer(Layer.mergeAll(NodeServices.layer, SurrealServerLive), {
  timeout: 30_000,
  excludeTestServices: true,
});
const describe = layer(NodeServices.layer);
const options = { tags: ["local"], timeout: 30_000 };

const TABLE = "__alchemy_migrations";

const migrationsDir = Effect.fn(function* (files: Record<string, string>) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const dir = yield* fs.makeTempDirectoryScoped({ prefix: "alchemy-surql-" });
  const write = Effect.fn(function* (entries: Record<string, string>) {
    for (const [name, sql] of Object.entries(entries)) {
      yield* fs.makeDirectory(path.dirname(path.join(dir, name)), { recursive: true });
      yield* fs.writeFileString(path.join(dir, name), sql);
    }
  });
  yield* write(files);
  return {
    dir,
    write,
    rename: (from: string, to: string) => fs.rename(path.join(dir, from), path.join(dir, to)),
  };
});

const migrate = (executor: SqlExecutor, dir: string, table?: string) =>
  runMigrations({
    input: { dir, ...(table !== undefined && { table }) },
    stamped: {},
    dialect: "surrealql",
    withExecutor: (apply) => apply(executor),
  });

const history = ({ run }: SurrealDatabase) =>
  run(`SELECT VALUE name FROM ${TABLE} ORDER BY name;`).pipe(Effect.map(([rows]) => rows));

const tables = ({ run }: SurrealDatabase) =>
  run("RETURN object::keys((INFO FOR DB).tables);").pipe(
    Effect.map(([names]) => (names as string[]).filter((name) => name !== TABLE).sort()),
  );

const open = Effect.gen(function* () {
  return yield* (yield* SurrealServer).database;
});

describeLive("surrealql migrations", (it) => {
  const test = it.effect.skipIf(surrealBin === undefined);

  test(
    "applies new files in order, once",
    () =>
      Effect.gen(function* () {
        const db = yield* open;
        const { dir, write } = yield* migrationsDir({
          "0001_note.surql":
            "DEFINE TABLE note SCHEMAFULL;\nDEFINE FIELD body ON note TYPE string;",
          "0002_seed.surql": "CREATE note SET body = 'first; second';",
        });
        const first = yield* migrate(db.executor, dir);
        expect(first.resolved.table).toBe(TABLE);
        expect(Object.keys(first.hashes)).toEqual(["0001_note.surql", "0002_seed.surql"]);
        expect(yield* history(db)).toEqual(["0001_note.surql", "0002_seed.surql"]);

        db.sent.length = 0;
        expect(yield* migrate(db.executor, dir)).toEqual(first);
        expect(db.sent.filter((sql) => sql.startsWith("BEGIN"))).toEqual([]);

        yield* write({ "0003_tag.surql": "DEFINE TABLE tag;" });
        yield* migrate(db.executor, dir);
        expect(db.sent.filter((sql) => sql.startsWith("BEGIN")).length).toBe(1);
        expect(yield* tables(db)).toEqual(["note", "tag"]);
        expect(yield* db.run("SELECT VALUE body FROM note;")).toEqual([["first; second"]]);
        const [rows] = yield* db.run(`SELECT hash, created_at, applied_at FROM ${TABLE};`);
        for (const row of rows as Array<Record<string, unknown>>) {
          expect(row.hash).toMatch(/^[0-9a-f]{64}$/);
          expect(row.created_at).toBe(null);
          expect(row.applied_at).toBeTruthy();
        }
      }),
    options,
  );

  test(
    "refuses an edited, a removed and a late file before running anything",
    () =>
      Effect.gen(function* () {
        const db = yield* open;
        const { dir, write, rename } = yield* migrationsDir({
          "0001_a.surql": "DEFINE TABLE a;",
          "0003_c.surql": "DEFINE TABLE c;",
        });
        yield* migrate(db.executor, dir);
        db.sent.length = 0;

        yield* write({ "0002_b.surql": "DEFINE TABLE b;" });
        const late = yield* Effect.flip(migrate(db.executor, dir));
        expect(late._tag).toBe("NonLinearMigrationHistoryError");
        yield* rename("0002_b.surql", "0004_b.surql");

        yield* write({ "0001_a.surql": "DEFINE TABLE a SCHEMAFULL;" });
        const edited = yield* Effect.flip(migrate(db.executor, dir));
        expect(edited._tag).toBe("RewrittenMigrationHistoryError");
        yield* write({ "0001_a.surql": "DEFINE TABLE a;" });

        yield* rename("0003_c.surql", "0003_c.txt");
        const removed = yield* Effect.flip(migrate(db.executor, dir));
        expect(removed._tag).toBe("RewrittenMigrationHistoryError");

        expect(db.sent.filter((sql) => sql.startsWith("BEGIN"))).toEqual([]);
        expect(yield* tables(db)).toEqual(["a", "c"]);
      }),
    options,
  );

  test(
    "keeps a renamed file applied, and its old name free for another file",
    () =>
      Effect.gen(function* () {
        const db = yield* open;
        const { dir, write, rename } = yield* migrationsDir({ "0003_a.sql": "DEFINE TABLE a;" });
        yield* migrate(db.executor, dir);
        yield* rename("0003_a.sql", "0001_a.surql");
        yield* migrate(db.executor, dir);
        expect(yield* history(db)).toEqual(["0001_a.surql"]);
        yield* write({ "0003_a.sql": "DEFINE TABLE b;" });
        yield* migrate(db.executor, dir);
        expect(yield* history(db)).toEqual(["0001_a.surql", "0003_a.sql"]);
        expect(yield* tables(db)).toEqual(["a", "b"]);
      }),
    options,
  );

  test(
    "rolls a failing file back, its DEFINE statements included, and resumes",
    () =>
      Effect.gen(function* () {
        const db = yield* open;
        const { dir, write } = yield* migrationsDir({
          "0001_a.surql": "DEFINE TABLE a;",
          "0002_b.surql": "DEFINE TABLE b;\nCREATE b:1;\nTHROW 'probe';\nDEFINE TABLE c;",
        });
        const error = yield* Effect.flip(migrate(db.executor, dir));
        expect(error._tag).toBe("MigrationError");
        expect(error.message).toContain("probe");
        expect(yield* tables(db)).toEqual(["a"]);
        expect(yield* history(db)).toEqual(["0001_a.surql"]);

        yield* write({ "0002_b.surql": "DEFINE TABLE b;" });
        yield* migrate(db.executor, dir);
        expect(yield* tables(db)).toEqual(["a", "b"]);
      }),
    options,
  );

  test(
    "applies a file once when two deploys race",
    () =>
      Effect.gen(function* () {
        for (let round = 0; round < 5; round++) {
          const db = yield* open;
          const { dir } = yield* migrationsDir({
            "0001_a.surql": "DEFINE TABLE a;\nCREATE a SET n = 1;",
            "0002_b.surql": "CREATE a SET n = 2;",
          });
          // Neither run sends the first file until both have found it pending.
          const both = yield* Deferred.make<void>();
          let ready = 0;
          const racing: SqlExecutor = {
            ...db.executor,
            batch: (statements) =>
              Effect.gen(function* () {
                if (statements.some((statement) => statement.includes("n = 1"))) {
                  if (++ready === 2) yield* Deferred.succeed(both, undefined);
                  yield* Deferred.await(both);
                }
                return yield* db.executor.batch(statements);
              }),
          };
          yield* Effect.all([migrate(racing, dir), migrate(racing, dir)], {
            concurrency: "unbounded",
          });
          expect(ready).toBe(2);
          expect(yield* history(db)).toEqual(["0001_a.surql", "0002_b.surql"]);
          expect(yield* db.run("SELECT VALUE n FROM a ORDER BY n;")).toEqual([[1, 2]]);
        }
      }),
    options,
  );

  test(
    "does not resend a file whose commit reply was lost",
    () =>
      Effect.gen(function* () {
        const db = yield* open;
        const { dir } = yield* migrationsDir({ "0001_a.surql": "CREATE a SET n = 1;" });
        let sends = 0;
        const lossy: SqlExecutor = {
          ...db.executor,
          batch: (statements) =>
            db.executor.batch(statements).pipe(
              Effect.andThen(
                statements.some((statement) => statement.includes("CREATE a"))
                  ? Effect.suspend(() => {
                      sends++;
                      return Effect.fail(new MigrationError({ message: "503", transient: true }));
                    })
                  : Effect.void,
              ),
            ),
        };
        yield* migrate(lossy, dir);
        expect(sends).toBe(1);
        expect(yield* db.run("SELECT VALUE n FROM a;")).toEqual([[1]]);
        expect(yield* history(db)).toEqual(["0001_a.surql"]);
      }),
    options,
  );

  test(
    "keeps history in a custom table, whatever its name needs quoting for",
    () =>
      Effect.gen(function* () {
        for (const table of ["my_migrations", "my-migrations", "it's `x`"]) {
          const db = yield* open;
          const { dir } = yield* migrationsDir({ "0001_it's.surql": "DEFINE TABLE a;" });
          expect((yield* migrate(db.executor, dir, table)).resolved.table).toBe(table);
          yield* migrate(db.executor, dir, table);
          const [rows] = yield* db.run(
            `SELECT VALUE name FROM ${quoteIdentifier(table, "surrealql")};`,
          );
          expect(rows).toEqual(["0001_it's.surql"]);
        }
      }),
    options,
  );

  test(
    "refuses to keep history in a table that holds something else",
    () =>
      Effect.gen(function* () {
        const db = yield* open;
        const { dir } = yield* migrationsDir({ "0001_a.surql": "DEFINE TABLE a;" });
        yield* db.run("CREATE loose SET x = 1; DEFINE TABLE typed; DEFINE FIELD x ON typed;");
        yield* db.run(
          "DEFINE TABLE old; DEFINE FIELD name ON old; DEFINE FIELD applied_at ON old;",
        );
        for (const table of ["loose", "typed", "old"]) {
          const error = yield* Effect.flip(migrate(db.executor, dir, table));
          expect(error.message).toContain("unrecognized column layout");
        }
        expect(yield* tables(db)).not.toContain("a");
      }),
    options,
  );

  test(
    "ignores the tables drizzle, prisma and wrangler keep",
    () =>
      Effect.gen(function* () {
        const db = yield* open;
        const { dir } = yield* migrationsDir({ "0001_a.surql": "DEFINE TABLE a;" });
        yield* db.run(
          `DEFINE TABLE __drizzle_migrations; DEFINE FIELD hash ON __drizzle_migrations; DEFINE FIELD name ON __drizzle_migrations;
           CREATE __drizzle_migrations SET hash = 'x', name = '0001_a.surql';`,
        );
        yield* migrate(db.executor, dir);
        expect(yield* tables(db)).toContain("a");
      }),
    options,
  );

  test(
    "commits files with comments, blocks, strings and regexes as SurrealDB reads them",
    () =>
      Effect.gen(function* () {
        const db = yield* open;
        const files = {
          "0001_empty.surql": "",
          "0002_only_comments.surql": "-- nothing; COMMIT\n// here\n# yet\n/* COMMIT; */",
          "0003_trailing_dash.surql": "DEFINE TABLE t3 -- COMMIT;",
          "0004_trailing_slash.surql": "DEFINE TABLE t4; // done;",
          "0005_trailing_hash.surql": "DEFINE TABLE t5 # done",
          "0006_trailing_block.surql": "DEFINE TABLE t6 /* done; */",
          "0007_function.surql":
            "DEFINE FUNCTION fn::f($x: int) {\n  LET $y = $x; -- }\n  IF $y > 1 { RETURN 'COMMIT;'; };\n  RETURN \"}\";\n};\nDEFINE TABLE t7;",
          "0008_strings.surql": "CREATE t8 SET s = 'it\\'s; BEGIN;', u = 'https://x.y/#z;';",
          "0009_identifiers.surql": "DEFINE TABLE `a;COMMIT;`; DEFINE TABLE ⟨b;COMMIT;⟩;",
          "0010_regex.surql":
            "CREATE t10 SET ok = string::matches('a\"b', /a\"b/);\nDEFINE TABLE t10b;",
          "0011_division.surql": 'CREATE t11 SET n = 8 / 2 / 2, s = "/";',
          "0012_event.surql":
            "DEFINE EVENT e ON t11 WHEN $event = 'CREATE' THEN { CREATE t12; UPDATE t11; };",
          "0013_wrapped.surql":
            "-- own transaction\nBEGIN TRANSACTION;\nDEFINE TABLE t13;\nCOMMIT TRANSACTION;",
          "0014_import.surql": "OPTION IMPORT;\nDEFINE TABLE t14;",
        };
        const { dir } = yield* migrationsDir(files);
        yield* migrate(db.executor, dir);
        expect(yield* history(db)).toEqual(Object.keys(files));
        expect(yield* tables(db)).toEqual(
          expect.arrayContaining([
            "t3",
            "t4",
            "t5",
            "t6",
            "t7",
            "t8",
            "t10",
            "t10b",
            "t11",
            "t13",
            "t14",
          ]),
        );
        expect(yield* db.run("RETURN [fn::f(2), fn::f(1)];")).toEqual([["COMMIT;", "}"]]);
        expect(yield* db.run("SELECT VALUE s FROM t8;")).toEqual([["it's; BEGIN;"]]);
        expect(yield* db.run("SELECT VALUE n FROM t11;")).toEqual([[2]]);
        const [applied] = yield* db.run(`SELECT VALUE applied_at FROM ${TABLE};`);
        expect((applied as unknown[]).every(Boolean)).toBe(true);
      }),
    options,
  );

  test(
    "refuses a file that would leave its transaction or its database",
    () =>
      Effect.gen(function* () {
        for (const [sql, reason] of [
          ["DEFINE TABLE b; COMMIT; DEFINE TABLE c;", "COMMIT"],
          ["BEGIN; DEFINE TABLE b; COMMIT; DEFINE TABLE c;", "BEGIN"],
          ["BEGIN; DEFINE TABLE b;", "BEGIN"],
          ["DEFINE TABLE b; cancel;", "CANCEL"],
          ["USE DB other; DEFINE TABLE b;", "USE"],
          ["DEFINE FUNCTION fn::f() { RETURN 1;", "block"],
          ["DEFINE TABLE b; /* oops", "comment"],
          ["CREATE b SET s = 'oops;", "quote"],
        ] as const) {
          const db = yield* open;
          const { dir } = yield* migrationsDir({
            "0001_a.surql": "DEFINE TABLE a;",
            "0002_b.surql": sql,
          });
          const error = yield* Effect.flip(migrate(db.executor, dir));
          expect(error._tag).toBe("MigrationError");
          expect(error.message).toContain("0002_b.surql");
          expect(error.message).toContain(reason);
          // The first file is fine, and still nothing ran.
          expect(yield* tables(db)).toEqual([]);
          expect(yield* history(db)).toEqual([]);
        }
      }),
    options,
  );
});

describe("surrealql migration files", (it) => {
  const files = {
    "0002_b.sql": "DEFINE TABLE b;",
    "0001_a.surql": "DEFINE TABLE a;",
    "0002_b.surql": "DEFINE TABLE b2;",
    "0010_d.surql": "DEFINE TABLE d;",
    "nested.surql": "DEFINE TABLE n;",
    "20240101000000_init/migration.sql": "DEFINE TABLE z;",
    "readme.md": "",
  };
  const unit = { tags: ["unit", "local"] };
  const classify = (dir: string, dialect?: "surrealql") =>
    classifyMigrationHistory({
      news: { migrations: dir },
      output: { migrationsTable: TABLE, migrationsHashes: {} },
      ...(dialect && { dialect }),
    });

  it.effect(
    "reads .sql and .surql together by prefix, then by full name",
    () =>
      Effect.gen(function* () {
        const { dir } = yield* migrationsDir(files);
        const { hashes } = yield* runMigrations({
          input: { dir },
          stamped: {},
          dialect: "surrealql",
          withExecutor: () => Effect.void,
        });
        expect(Object.keys(hashes)).toEqual([
          "0001_a.surql",
          "0002_b.sql",
          "0002_b.surql",
          "0010_d.surql",
          "20240101000000_init/migration.sql",
          "nested.surql",
        ]);
        const news = { migrations: dir };
        const output = { migrationsTable: TABLE, migrationsHashes: hashes };
        expect(yield* diffMigrations({ news, output, dialect: "surrealql" })).toBe(false);
      }),
    unit,
  );

  it.effect(
    "leaves .surql files out for every other dialect",
    () =>
      Effect.gen(function* () {
        const { dir } = yield* migrationsDir({ "0001_a.surql": "DEFINE TABLE a;" });
        expect((yield* classify(dir)).kind).toBe("none");
        expect((yield* classify(dir, "surrealql")).kind).toBe("pending");
      }),
    unit,
  );

  it.effect(
    "refuses a SurrealQL executor when the run did not name the dialect",
    () =>
      Effect.gen(function* () {
        const { dir } = yield* migrationsDir({ "0001_a.sql": "DEFINE TABLE a;" });
        const unused = () => Effect.die("the executor ran");
        const error = yield* Effect.flip(
          runMigrations({
            input: { dir },
            stamped: {},
            withExecutor: (apply) => apply({ dialect: "surrealql", query: unused, batch: unused }),
          }),
        );
        expect(error.message).toContain('dialect: "surrealql"');
      }),
    unit,
  );
});

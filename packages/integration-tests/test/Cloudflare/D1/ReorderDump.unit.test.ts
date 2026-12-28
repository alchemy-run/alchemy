import { Database } from "bun:sqlite";
import { reorderD1Dump } from "@alchemy.run/cloudflare/D1/ReorderDump";
import { splitSqliteStatements } from "@alchemy.run/sql/SqlFile";
import { describe, expect, test } from "@alchemy.run/test";

const tags = ["unit", "provider:cloudflare", "provider:cloudflare:d1", "local"];

/**
 * Reorder a dump and assert the helper is idempotent: a reordered dump is
 * itself a valid dump, so reordering it again must be a no-op.
 */
const reorder = (sql: string): string => {
  const reordered = reorderD1Dump(sql);
  expect(reorderD1Dump(reordered)).toBe(reordered);
  return reordered;
};

const statementsOf = (sql: string): string[] => splitSqliteStatements(sql);

const indexOfStatement = (statements: ReadonlyArray<string>, pattern: RegExp): number => {
  const index = statements.findIndex((statement) => pattern.test(statement));
  expect(index).toBeGreaterThanOrEqual(0);
  return index;
};

const lastIndexOfStatement = (statements: ReadonlyArray<string>, pattern: RegExp): number => {
  let index = -1;
  statements.forEach((statement, i) => {
    if (pattern.test(statement)) index = i;
  });
  expect(index).toBeGreaterThanOrEqual(0);
  return index;
};

const expectOrder = (sql: string, ...needles: string[]): void => {
  const indexes = needles.map((needle) => {
    const index = sql.indexOf(needle);
    expect(index).toBeGreaterThanOrEqual(0);
    return index;
  });
  for (let i = 1; i < indexes.length; i++) {
    expect(indexes[i - 1]).toBeLessThan(indexes[i]);
  }
};

/**
 * Execute a dump statement-by-statement in an in-memory SQLite database with
 * foreign keys enforced. Autocommit between statements is stricter than D1's
 * batched import: `PRAGMA defer_foreign_keys` resets at every commit, so
 * parent-first ordering must hold on its own. Pass `transaction: true` for
 * cyclic or child-first self-referential data that relies on deferred checks.
 */
const execute = (
  sql: string,
  options: { foreignKeys?: boolean; transaction?: boolean } = {},
): Database => {
  const db = new Database(":memory:");
  db.run(`PRAGMA foreign_keys=${options.foreignKeys === false ? "OFF" : "ON"};`);
  const statements = statementsOf(sql);
  if (options.transaction) db.run("BEGIN");
  try {
    for (const statement of statements) db.run(statement);
    if (options.transaction) db.run("COMMIT");
  } catch (error) {
    if (options.transaction) {
      try {
        db.run("ROLLBACK");
      } catch {
        // SQLite may already have rolled the transaction back.
      }
    }
    db.close();
    throw error;
  }
  return db;
};

const withDb = <A>(
  sql: string,
  fn: (db: Database) => A,
  options?: { foreignKeys?: boolean; transaction?: boolean },
): A => {
  const db = execute(sql, options);
  try {
    return fn(db);
  } finally {
    db.close();
  }
};

const foreignKeysOf = (db: Database, table: string) =>
  (
    db.query(`PRAGMA foreign_key_list(${table})`).all() as Array<{
      table: string;
      from: string;
      to: string;
    }>
  ).map((fk) => ({ table: fk.table, from: fk.from, to: fk.to }));

describe("reorderD1Dump", () => {
  test(
    "reorders the reporter's repro: child table before parent table",
    () => {
      const input = [
        "PRAGMA defer_foreign_keys=TRUE;",
        "CREATE TABLE a_child (id INTEGER PRIMARY KEY, parent_id INTEGER REFERENCES b_parent(id));",
        "INSERT INTO a_child (id, parent_id) VALUES (1, 1);",
        "CREATE TABLE b_parent (id INTEGER PRIMARY KEY);",
        "INSERT INTO b_parent (id) VALUES (1);",
      ].join("\n");

      // The dump as exported fails when replayed statement-by-statement: the
      // child's INSERT is prepared before its parent table exists.
      expect(() => execute(input)).toThrow(/no such table: main\.b_parent/);

      const reordered = reorder(input);
      const statements = statementsOf(reordered);
      expectOrder(reordered, "PRAGMA defer_foreign_keys=TRUE", "CREATE TABLE a_child");
      expect(lastIndexOfStatement(statements, /^CREATE TABLE/i)).toBeLessThan(
        indexOfStatement(statements, /^INSERT INTO/i),
      );
      expect(indexOfStatement(statements, /^INSERT INTO\s+b_parent\b/i)).toBeLessThan(
        indexOfStatement(statements, /^INSERT INTO\s+a_child\b/i),
      );

      withDb(reordered, (db) => {
        expect(db.query("SELECT id, parent_id FROM a_child").all()).toEqual([
          { id: 1, parent_id: 1 },
        ]);
        expect(db.query("SELECT id FROM b_parent").all()).toEqual([{ id: 1 }]);
      });
    },
    { tags },
  );

  test(
    "orders inserts along a foreign-key chain parent-first",
    () => {
      const input = [
        "CREATE TABLE c (id INTEGER PRIMARY KEY, b_id INTEGER REFERENCES b(id));",
        "INSERT INTO c (id, b_id) VALUES (1, 1);",
        "CREATE TABLE b (id INTEGER PRIMARY KEY, a_id INTEGER REFERENCES a(id));",
        "INSERT INTO b (id, a_id) VALUES (1, 1);",
        "CREATE TABLE a (id INTEGER PRIMARY KEY);",
        "INSERT INTO a (id) VALUES (1);",
      ].join("\n");

      const reordered = reorder(input);
      const statements = statementsOf(reordered);
      expect(lastIndexOfStatement(statements, /^CREATE TABLE/i)).toBeLessThan(
        indexOfStatement(statements, /^INSERT INTO/i),
      );
      expect(indexOfStatement(statements, /^INSERT INTO\s+a\b/i)).toBeLessThan(
        indexOfStatement(statements, /^INSERT INTO\s+b\b/i),
      );
      expect(indexOfStatement(statements, /^INSERT INTO\s+b\b/i)).toBeLessThan(
        indexOfStatement(statements, /^INSERT INTO\s+c\b/i),
      );

      withDb(reordered, (db) => {
        expect(db.query("SELECT id FROM a").all()).toEqual([{ id: 1 }]);
        expect(db.query("SELECT id, a_id FROM b").all()).toEqual([{ id: 1, a_id: 1 }]);
        expect(db.query("SELECT id, b_id FROM c").all()).toEqual([{ id: 1, b_id: 1 }]);
      });
    },
    { tags },
  );

  test(
    "resolves foreign keys through quoted and schema-qualified identifiers",
    () => {
      const input = [
        "CREATE TABLE foo_child (id TEXT PRIMARY KEY, foo_id TEXT REFERENCES foo(id));",
        'CREATE TABLE "a""b" (id TEXT PRIMARY KEY, parent_id TEXT REFERENCES [a b](id));',
        "CREATE TABLE [a b] (id TEXT PRIMARY KEY);",
        'CREATE TABLE `a``b` (id TEXT PRIMARY KEY, ab_id TEXT REFERENCES "a""b"(id));',
        "CREATE TABLE 'a''b' (id TEXT PRIMARY KEY);",
        "CREATE TABLE main.foo (id TEXT PRIMARY KEY, ab_id TEXT REFERENCES 'a''b'(id));",
        "CREATE INDEX foo_ab_idx ON foo (ab_id);",
        "INSERT INTO foo_child (id, foo_id) VALUES ('fc1', 'f1');",
        "INSERT INTO \"a\"\"b\" (id, parent_id) VALUES ('c1', 'p1');",
        "INSERT INTO [a b] (id) VALUES ('p1');",
        "INSERT INTO `a``b` (id, ab_id) VALUES ('c2', 'c1');",
        "INSERT INTO 'a''b' (id) VALUES ('s1');",
        "INSERT INTO main.foo (id, ab_id) VALUES ('f1', 's1');",
      ].join("\n");

      const reordered = reorder(input);
      const statements = statementsOf(reordered);
      expect(lastIndexOfStatement(statements, /^CREATE TABLE/i)).toBeLessThan(
        indexOfStatement(statements, /^INSERT INTO/i),
      );
      expect(indexOfStatement(statements, /^INSERT INTO\s+\[a b\]/i)).toBeLessThan(
        indexOfStatement(statements, /^INSERT INTO\s+"a""b"/i),
      );
      expect(indexOfStatement(statements, /^INSERT INTO\s+"a""b"/i)).toBeLessThan(
        indexOfStatement(statements, /^INSERT INTO\s+`a``b`/i),
      );
      expect(indexOfStatement(statements, /^INSERT INTO\s+'a''b'/i)).toBeLessThan(
        indexOfStatement(statements, /^INSERT INTO\s+main\.foo/i),
      );
      expect(indexOfStatement(statements, /^INSERT INTO\s+main\.foo/i)).toBeLessThan(
        indexOfStatement(statements, /^INSERT INTO\s+foo_child/i),
      );
      expect(indexOfStatement(statements, /^INSERT INTO\s+foo_child/i)).toBeLessThan(
        indexOfStatement(statements, /^CREATE INDEX\s+foo_ab_idx/i),
      );

      withDb(reordered, (db) => {
        expect(db.query('SELECT id, parent_id FROM "a""b"').all()).toEqual([
          { id: "c1", parent_id: "p1" },
        ]);
        expect(db.query("SELECT id FROM [a b]").all()).toEqual([{ id: "p1" }]);
        expect(db.query("SELECT id, ab_id FROM `a``b`").all()).toEqual([{ id: "c2", ab_id: "c1" }]);
        expect(db.query("SELECT id FROM 'a''b'").all()).toEqual([{ id: "s1" }]);
        expect(db.query("SELECT id, ab_id FROM main.foo").all()).toEqual([
          { id: "f1", ab_id: "s1" },
        ]);
        expect(db.query("SELECT id, foo_id FROM foo_child").all()).toEqual([
          { id: "fc1", foo_id: "f1" },
        ]);
        expect(foreignKeysOf(db, "foo")).toContainEqual({
          table: "a'b",
          from: "ab_id",
          to: "id",
        });
      });
    },
    { tags },
  );

  test(
    "ignores REFERENCES inside strings and comments when building the FK graph",
    () => {
      const input = [
        "CREATE TABLE a (",
        "  id INTEGER PRIMARY KEY,",
        "  note TEXT DEFAULT 'it''s; REFERENCES zzz; -- not a fk'",
        ");",
        "CREATE TABLE b (",
        "  id INTEGER PRIMARY KEY,",
        "  -- REFERENCES zzz(id);",
        "  a_id INTEGER REFERENCES a(id)",
        ");",
        "CREATE TABLE zzz (id INTEGER PRIMARY KEY);",
        "INSERT INTO a (id, note) VALUES (1, 'semi; REFERENCES zzz');",
        "INSERT INTO b (id, a_id) VALUES (1, 1);",
        "INSERT INTO zzz (id) VALUES (1);",
      ].join("\n");

      const reordered = reorder(input);
      const statements = statementsOf(reordered);
      expect(lastIndexOfStatement(statements, /^CREATE TABLE/i)).toBeLessThan(
        indexOfStatement(statements, /^INSERT INTO/i),
      );
      // A false edge a -> zzz would place zzz before a and b.
      expect(indexOfStatement(statements, /^INSERT INTO\s+a\b/i)).toBeLessThan(
        indexOfStatement(statements, /^INSERT INTO\s+zzz\b/i),
      );
      expect(indexOfStatement(statements, /^INSERT INTO\s+b\b/i)).toBeLessThan(
        indexOfStatement(statements, /^INSERT INTO\s+zzz\b/i),
      );

      withDb(reordered, (db) => {
        expect(db.query("SELECT id FROM a ORDER BY id").all()).toEqual([{ id: 1 }]);
        expect(db.query("SELECT id, a_id FROM b").all()).toEqual([{ id: 1, a_id: 1 }]);
        expect(db.query("SELECT id FROM zzz").all()).toEqual([{ id: 1 }]);
      });
    },
    { tags },
  );

  test(
    "emits triggers after rows so they do not fire on copied rows",
    () => {
      const input = [
        "CREATE TABLE items (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT);",
        "CREATE TABLE audit (id INTEGER PRIMARY KEY AUTOINCREMENT, item_id INTEGER, action TEXT);",
        "CREATE TRIGGER items_audit AFTER INSERT ON items",
        "BEGIN",
        "  INSERT INTO audit (item_id, action)",
        "  VALUES (NEW.id, CASE WHEN NEW.name = 'x; END' THEN 'special' ELSE 'normal' END);",
        "END;",
        "INSERT INTO items (name) VALUES ('one');",
        "INSERT INTO items (name) VALUES ('two');",
      ].join("\n");

      const reordered = reorder(input);
      const statements = statementsOf(reordered);
      const trigger = indexOfStatement(statements, /^CREATE TRIGGER/i);
      expect(trigger).toBeGreaterThan(lastIndexOfStatement(statements, /^INSERT INTO/i));
      expect(statements[trigger]).toContain("CASE WHEN NEW.name = 'x; END'");
      expect(statements[trigger]).toContain("END");

      withDb(reordered, (db) => {
        expect(db.query("SELECT id, name FROM items ORDER BY id").all()).toEqual([
          { id: 1, name: "one" },
          { id: 2, name: "two" },
        ]);
        expect(db.query("SELECT * FROM audit").all()).toEqual([]);

        db.run("INSERT INTO items (name) VALUES ('x; END')");
        db.run("INSERT INTO items (name) VALUES ('other')");
        expect(db.query("SELECT item_id, action FROM audit ORDER BY id").all()).toEqual([
          { item_id: 3, action: "special" },
          { item_id: 4, action: "normal" },
        ]);
      });
    },
    { tags },
  );

  test(
    "emits indexes and views after rows in their original relative order",
    () => {
      const input = [
        "CREATE TABLE a_child (id INTEGER PRIMARY KEY, parent_id INTEGER REFERENCES b_parent(id));",
        "CREATE TABLE b_parent (id INTEGER PRIMARY KEY);",
        "CREATE INDEX a_child_parent_idx ON a_child (parent_id);",
        "CREATE UNIQUE INDEX b_parent_id_idx ON b_parent (id);",
        "CREATE VIEW child_parent AS SELECT c.id AS child_id, p.id AS parent_id FROM a_child c JOIN b_parent p ON p.id = c.parent_id;",
        "INSERT INTO a_child (id, parent_id) VALUES (1, 1);",
        "INSERT INTO b_parent (id) VALUES (1);",
      ].join("\n");

      const reordered = reorder(input);
      const statements = statementsOf(reordered);
      const lastInsert = lastIndexOfStatement(statements, /^INSERT INTO/i);
      const index = indexOfStatement(statements, /^CREATE INDEX/i);
      const uniqueIndex = indexOfStatement(statements, /^CREATE UNIQUE INDEX/i);
      const view = indexOfStatement(statements, /^CREATE VIEW/i);
      expect(lastInsert).toBeLessThan(index);
      expect(index).toBeLessThan(uniqueIndex);
      expect(uniqueIndex).toBeLessThan(view);

      withDb(reordered, (db) => {
        expect(db.query("SELECT id, parent_id FROM a_child").all()).toEqual([
          { id: 1, parent_id: 1 },
        ]);
        expect(db.query("SELECT id FROM b_parent").all()).toEqual([{ id: 1 }]);
        expect(db.query("SELECT child_id, parent_id FROM child_parent").all()).toEqual([
          { child_id: 1, parent_id: 1 },
        ]);
        expect(
          db.query("SELECT name FROM sqlite_schema WHERE type = 'index' ORDER BY name").all(),
        ).toEqual([{ name: "a_child_parent_idx" }, { name: "b_parent_id_idx" }]);
      });
    },
    { tags },
  );

  test(
    "restores sqlite_sequence high-water marks after the table inserts",
    () => {
      const input = [
        "CREATE TABLE items (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT);",
        "INSERT INTO items (name) VALUES ('one');",
        "INSERT INTO items (name) VALUES ('two');",
        "DELETE FROM items WHERE id = 2;",
        "DELETE FROM sqlite_sequence;",
        'INSERT INTO "sqlite_sequence" ("name","seq") VALUES(\'items\',2);',
      ].join("\n");

      const reordered = reorder(input);
      const statements = statementsOf(reordered);
      const lastInsert = lastIndexOfStatement(statements, /^INSERT INTO\s+items\b/i);
      const deleteSequence = indexOfStatement(
        statements,
        /^DELETE FROM\s+(?:"sqlite_sequence"|sqlite_sequence)(?=\s|\(|$)/i,
      );
      const sequenceInsert = indexOfStatement(
        statements,
        /^INSERT INTO\s+(?:"sqlite_sequence"|sqlite_sequence)(?=\s|\(|$)/i,
      );
      expect(lastInsert).toBeLessThan(deleteSequence);
      expect(deleteSequence).toBeLessThan(sequenceInsert);

      withDb(reordered, (db) => {
        expect(db.query("SELECT name, seq FROM sqlite_sequence").all()).toEqual([
          { name: "items", seq: 2 },
        ]);
        db.run("INSERT INTO items (name) VALUES ('three')");
        expect(db.query("SELECT id, name FROM items ORDER BY id").all()).toEqual([
          { id: 1, name: "one" },
          { id: 3, name: "three" },
        ]);
      });
    },
    { tags },
  );

  test(
    "synthesizes DELETE FROM sqlite_sequence before sequence inserts",
    () => {
      const input = [
        "CREATE TABLE items (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT);",
        "INSERT INTO items (id, name) VALUES (1, 'one');",
        'INSERT INTO "sqlite_sequence" ("name","seq") VALUES(\'items\',2);',
      ].join("\n");

      const reordered = reorder(input);
      const statements = statementsOf(reordered);
      expect(
        indexOfStatement(
          statements,
          /^DELETE FROM\s+(?:"sqlite_sequence"|sqlite_sequence)(?=\s|\(|$)/i,
        ),
      ).toBeLessThan(
        indexOfStatement(
          statements,
          /^INSERT INTO\s+(?:"sqlite_sequence"|sqlite_sequence)(?=\s|\(|$)/i,
        ),
      );

      withDb(reordered, (db) => {
        expect(db.query("SELECT name, seq FROM sqlite_sequence").all()).toEqual([
          { name: "items", seq: 2 },
        ]);
        db.run("INSERT INTO items (name) VALUES ('three')");
        expect(db.query("SELECT id FROM items WHERE name = 'three'").all()).toEqual([{ id: 3 }]);
      });
    },
    { tags },
  );

  test(
    "runs ANALYZE before app data and sqlite_stat inserts",
    () => {
      const input = [
        "CREATE TABLE t (id INTEGER PRIMARY KEY, name TEXT);",
        "INSERT INTO t (id, name) VALUES (1, 'a');",
        "ANALYZE sqlite_schema;",
        "INSERT INTO \"sqlite_stat1\" VALUES('t','idx','1');",
      ].join("\n");

      const reordered = reorder(input);
      const statements = statementsOf(reordered);
      const analyze = indexOfStatement(statements, /^ANALYZE\b/i);
      const appInsert = indexOfStatement(statements, /^INSERT INTO\s+t\b/i);
      const statInsert = indexOfStatement(statements, /^INSERT INTO\s+"?sqlite_stat1"?/i);
      expect(analyze).toBeLessThan(appInsert);
      expect(appInsert).toBeLessThan(statInsert);

      withDb(reordered, (db) => {
        expect(db.query("SELECT tbl, idx, stat FROM sqlite_stat1").all()).toEqual([
          { tbl: "t", idx: "idx", stat: "1" },
        ]);
      });
    },
    { tags },
  );

  test(
    "synthesizes ANALYZE sqlite_schema when stat inserts are present without ANALYZE",
    () => {
      const input = [
        "CREATE TABLE t (id INTEGER PRIMARY KEY, name TEXT);",
        "INSERT INTO t (id, name) VALUES (1, 'a');",
        "INSERT INTO \"sqlite_stat1\" VALUES('t','idx','1');",
      ].join("\n");

      const reordered = reorder(input);
      const statements = statementsOf(reordered);
      expect(indexOfStatement(statements, /^ANALYZE\b/i)).toBeLessThan(
        indexOfStatement(statements, /^INSERT INTO\s+"?sqlite_stat1"?/i),
      );

      withDb(reordered, (db) => {
        expect(db.query("SELECT tbl, idx, stat FROM sqlite_stat1").all()).toEqual([
          { tbl: "t", idx: "idx", stat: "1" },
        ]);
      });
    },
    { tags },
  );

  test(
    "breaks foreign-key cycles deterministically and runs with deferred foreign keys",
    () => {
      const input = [
        "PRAGMA defer_foreign_keys=TRUE;",
        "CREATE TABLE a (id INTEGER PRIMARY KEY, b_id INTEGER REFERENCES b(id));",
        "CREATE TABLE b (id INTEGER PRIMARY KEY, a_id INTEGER REFERENCES a(id));",
        "INSERT INTO a (id, b_id) VALUES (1, 1);",
        "INSERT INTO b (id, a_id) VALUES (1, 1);",
      ].join("\n");

      const reordered = reorder(input);
      expect(reorderD1Dump(input)).toBe(reordered);
      const statements = statementsOf(reordered);
      expect(lastIndexOfStatement(statements, /^CREATE TABLE/i)).toBeLessThan(
        indexOfStatement(statements, /^INSERT INTO/i),
      );
      expect(indexOfStatement(statements, /^INSERT INTO\s+a\b/i)).toBeGreaterThanOrEqual(0);
      expect(indexOfStatement(statements, /^INSERT INTO\s+b\b/i)).toBeGreaterThanOrEqual(0);

      withDb(
        reordered,
        (db) => {
          expect(db.query("SELECT id, b_id FROM a").all()).toEqual([{ id: 1, b_id: 1 }]);
          expect(db.query("SELECT id, a_id FROM b").all()).toEqual([{ id: 1, a_id: 1 }]);
        },
        { transaction: true },
      );
    },
    { tags },
  );

  test(
    "breaks a cycle before a dependent table when the dependent sorts first",
    () => {
      const input = [
        "PRAGMA defer_foreign_keys=TRUE;",
        "CREATE TABLE c (id INTEGER PRIMARY KEY, a_id INTEGER REFERENCES a(id));",
        "CREATE TABLE a (id INTEGER PRIMARY KEY, b_id INTEGER REFERENCES b(id));",
        "CREATE TABLE b (id INTEGER PRIMARY KEY, a_id INTEGER REFERENCES a(id));",
        "INSERT INTO c (id, a_id) VALUES (1, 1);",
        "INSERT INTO a (id, b_id) VALUES (1, 1);",
        "INSERT INTO b (id, a_id) VALUES (1, 1);",
      ].join("\n");

      const reordered = reorder(input);
      const statements = statementsOf(reordered);
      expect(indexOfStatement(statements, /^INSERT INTO\s+a\b/i)).toBeLessThan(
        indexOfStatement(statements, /^INSERT INTO\s+c\b/i),
      );

      withDb(
        reordered,
        (db) => {
          expect(db.query("SELECT id, a_id FROM c").all()).toEqual([{ id: 1, a_id: 1 }]);
          expect(db.query("SELECT id, b_id FROM a").all()).toEqual([{ id: 1, b_id: 1 }]);
          expect(db.query("SELECT id, a_id FROM b").all()).toEqual([{ id: 1, a_id: 1 }]);
        },
        { transaction: true },
      );
    },
    { tags },
  );

  test(
    "ignores self-references when ordering tables and defers child-first rows",
    () => {
      const input = [
        "CREATE TABLE nodes (id INTEGER PRIMARY KEY, parent_id INTEGER REFERENCES nodes(id));",
        "CREATE TABLE z (id INTEGER PRIMARY KEY);",
        "INSERT INTO nodes (id, parent_id) VALUES (1, NULL);",
        "INSERT INTO nodes (id, parent_id) VALUES (2, 1);",
        "INSERT INTO z (id) VALUES (1);",
      ].join("\n");

      const reordered = reorder(input);
      const statements = statementsOf(reordered);
      expect(indexOfStatement(statements, /^INSERT INTO\s+nodes\b/i)).toBeLessThan(
        indexOfStatement(statements, /^INSERT INTO\s+z\b/i),
      );

      withDb(reordered, (db) => {
        expect(db.query("SELECT id, parent_id FROM nodes ORDER BY id").all()).toEqual([
          { id: 1, parent_id: null },
          { id: 2, parent_id: 1 },
        ]);
        expect(db.query("SELECT id FROM z").all()).toEqual([{ id: 1 }]);
      });

      const childFirst = [
        "CREATE TABLE nodes (id INTEGER PRIMARY KEY, parent_id INTEGER REFERENCES nodes(id));",
        "INSERT INTO nodes (id, parent_id) VALUES (2, 1);",
        "INSERT INTO nodes (id, parent_id) VALUES (1, NULL);",
      ].join("\n");
      withDb(
        reorder(childFirst),
        (db) => {
          expect(db.query("SELECT id, parent_id FROM nodes ORDER BY id").all()).toEqual([
            { id: 1, parent_id: null },
            { id: 2, parent_id: 1 },
          ]);
        },
        { transaction: true },
      );
    },
    { tags },
  );

  test(
    "handles empty, comment-only and pragma-only dumps",
    () => {
      expect(statementsOf(reorderD1Dump(""))).toEqual([]);
      expect(statementsOf(reorderD1Dump("   \n\t "))).toEqual([]);
      expect(statementsOf(reorderD1Dump("-- only a comment\n"))).toEqual([]);

      const pragmaOnly = reorder("PRAGMA defer_foreign_keys=TRUE;");
      expect(pragmaOnly).toContain("PRAGMA defer_foreign_keys=TRUE");
      withDb(pragmaOnly, () => {});

      const twoPragmas = reorder("PRAGMA foreign_keys=OFF;\nPRAGMA defer_foreign_keys=TRUE;");
      expectOrder(twoPragmas, "PRAGMA foreign_keys=OFF", "PRAGMA defer_foreign_keys=TRUE");
    },
    { tags },
  );

  test(
    "matches table names case-insensitively while preserving the original SQL",
    () => {
      const input = [
        "CREATE TABLE Parent (id INTEGER PRIMARY KEY);",
        "CREATE TABLE Child (id INTEGER PRIMARY KEY, parent_id INTEGER REFERENCES parent(id));",
        "INSERT INTO Child (id, parent_id) VALUES (1, 1);",
        "INSERT INTO Parent (id) VALUES (1);",
      ].join("\n");

      const reordered = reorder(input);
      expect(reordered).toContain("CREATE TABLE Parent");
      expect(reordered).toContain("CREATE TABLE Child");
      const statements = statementsOf(reordered);
      expect(indexOfStatement(statements, /^INSERT INTO\s+Parent\b/i)).toBeLessThan(
        indexOfStatement(statements, /^INSERT INTO\s+Child\b/i),
      );

      withDb(reordered, (db) => {
        expect(db.query("SELECT id FROM Parent").all()).toEqual([{ id: 1 }]);
        expect(db.query("SELECT id, parent_id FROM Child").all()).toEqual([
          { id: 1, parent_id: 1 },
        ]);
      });
    },
    { tags },
  );

  test(
    "recognizes CREATE TABLE IF NOT EXISTS",
    () => {
      const input = [
        "CREATE TABLE IF NOT EXISTS a_child (id INTEGER PRIMARY KEY, parent_id INTEGER REFERENCES b_parent(id));",
        "INSERT INTO a_child (id, parent_id) VALUES (1, 1);",
        "CREATE TABLE IF NOT EXISTS b_parent (id INTEGER PRIMARY KEY);",
        "INSERT INTO b_parent (id) VALUES (1);",
      ].join("\n");

      const reordered = reorder(input);
      const statements = statementsOf(reordered);
      expect(lastIndexOfStatement(statements, /^CREATE TABLE IF NOT EXISTS/i)).toBeLessThan(
        indexOfStatement(statements, /^INSERT INTO/i),
      );
      expect(indexOfStatement(statements, /^INSERT INTO\s+b_parent\b/i)).toBeLessThan(
        indexOfStatement(statements, /^INSERT INTO\s+a_child\b/i),
      );

      withDb(reordered, (db) => {
        expect(db.query("SELECT id FROM b_parent").all()).toEqual([{ id: 1 }]);
        expect(db.query("SELECT id, parent_id FROM a_child").all()).toEqual([
          { id: 1, parent_id: 1 },
        ]);
      });
    },
    { tags },
  );

  test(
    "preserves multi-row INSERT statements as one statement",
    () => {
      const input = [
        "CREATE TABLE colors (id INTEGER PRIMARY KEY, name TEXT NOT NULL);",
        "INSERT INTO colors (id, name) VALUES (1, 'red'), (2, 'green'), (3, 'blue');",
      ].join("\n");

      const reordered = reorder(input);
      const inserts = statementsOf(reordered).filter((statement) =>
        /^INSERT INTO\s+colors\b/i.test(statement),
      );
      expect(inserts).toHaveLength(1);
      expect(inserts[0]).toContain("'red'");
      expect(inserts[0]).toContain("'green'");
      expect(inserts[0]).toContain("'blue'");

      withDb(reordered, (db) => {
        expect(db.query("SELECT id, name FROM colors ORDER BY id").all()).toEqual([
          { id: 1, name: "red" },
          { id: 2, name: "green" },
          { id: 3, name: "blue" },
        ]);
      });
    },
    { tags },
  );

  test(
    "strips transaction control statements",
    () => {
      const input = [
        "BEGIN;",
        "CREATE TABLE t (id INTEGER PRIMARY KEY, name TEXT);",
        "INSERT INTO t (id, name) VALUES (1, 'a');",
        "SAVEPOINT sp1;",
        "INSERT INTO t (id, name) VALUES (2, 'b');",
        "RELEASE sp1;",
        "COMMIT;",
        "ROLLBACK;",
        "END;",
      ].join("\n");

      const reordered = reorder(input);
      const statements = statementsOf(reordered);
      expect(
        statements.filter((statement) =>
          /^(?:BEGIN|COMMIT|END|SAVEPOINT|RELEASE|ROLLBACK)\b/i.test(statement),
        ),
      ).toEqual([]);

      withDb(reordered, (db) => {
        expect(db.query("SELECT id, name FROM t ORDER BY id").all()).toEqual([
          { id: 1, name: "a" },
          { id: 2, name: "b" },
        ]);
      });
    },
    { tags },
  );

  test(
    "strips a leading UTF-8 BOM",
    () => {
      const input =
        "\uFEFFCREATE TABLE t (id INTEGER PRIMARY KEY);\nINSERT INTO t (id) VALUES (1);";
      const reordered = reorder(input);
      expect(reordered.includes("\uFEFF")).toBe(false);
      expect(statementsOf(reordered)[0]).toMatch(/^CREATE TABLE t\b/i);

      withDb(reordered, (db) => {
        expect(db.query("SELECT id FROM t").all()).toEqual([{ id: 1 }]);
      });
    },
    { tags },
  );

  test(
    "handles trailing line comments with and without a final newline",
    () => {
      const withNewline = [
        "CREATE TABLE t (id INTEGER PRIMARY KEY);",
        "INSERT INTO t (id) VALUES (1);",
        "-- trailing comment with ; and REFERENCES missing_parent",
        "",
      ].join("\n");
      const withoutNewline =
        "CREATE TABLE t (id INTEGER PRIMARY KEY);\nINSERT INTO t (id) VALUES (1); -- trailing comment";
      const commentBeforeSemicolon =
        "CREATE TABLE t (id INTEGER PRIMARY KEY);\nINSERT INTO t (id) VALUES (1) -- trailing comment\n;";

      for (const input of [withNewline, withoutNewline, commentBeforeSemicolon]) {
        const reordered = reorder(input);
        expect(
          statementsOf(reordered).filter((statement) => statement.trimStart().startsWith("--")),
        ).toEqual([]);
        withDb(reordered, (db) => {
          expect(db.query("SELECT id FROM t").all()).toEqual([{ id: 1 }]);
        });
      }
    },
    { tags },
  );

  test(
    "classifies INSERT OR REPLACE and INSERT OR IGNORE as inserts",
    () => {
      const input = [
        "CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);",
        "INSERT OR REPLACE INTO settings (key, value) VALUES ('mode', 'v1');",
        "INSERT OR IGNORE INTO settings (key, value) VALUES ('mode', 'v2');",
        "CREATE TABLE a_child (id TEXT PRIMARY KEY, parent_id TEXT REFERENCES b_parent(id));",
        "CREATE TABLE b_parent (id TEXT PRIMARY KEY);",
        "INSERT OR IGNORE INTO a_child (id, parent_id) VALUES ('c1', 'p1');",
        "INSERT OR REPLACE INTO b_parent (id) VALUES ('p1');",
      ].join("\n");

      const reordered = reorder(input);
      const statements = statementsOf(reordered);
      expect(indexOfStatement(statements, /^INSERT OR REPLACE INTO\s+b_parent\b/i)).toBeLessThan(
        indexOfStatement(statements, /^INSERT OR IGNORE INTO\s+a_child\b/i),
      );
      expect(indexOfStatement(statements, /^INSERT OR REPLACE INTO\s+settings\b/i)).toBeLessThan(
        indexOfStatement(statements, /^INSERT OR IGNORE INTO\s+settings\b/i),
      );

      withDb(reordered, (db) => {
        expect(db.query("SELECT key, value FROM settings").all()).toEqual([
          { key: "mode", value: "v1" },
        ]);
        expect(db.query("SELECT id FROM b_parent").all()).toEqual([{ id: "p1" }]);
        expect(db.query("SELECT id, parent_id FROM a_child").all()).toEqual([
          { id: "c1", parent_id: "p1" },
        ]);
      });
    },
    { tags },
  );

  test(
    "emits ALTER TABLE before the inserts that depend on the added column",
    () => {
      const input = [
        "CREATE TABLE t (id INTEGER PRIMARY KEY);",
        "INSERT INTO t (id, name) VALUES (1, 'a');",
        "ALTER TABLE t ADD COLUMN name TEXT;",
      ].join("\n");

      const reordered = reorder(input);
      const statements = statementsOf(reordered);
      expect(indexOfStatement(statements, /^ALTER TABLE\s+t\b/i)).toBeLessThan(
        indexOfStatement(statements, /^INSERT INTO\s+t\b/i),
      );

      withDb(reordered, (db) => {
        expect(db.query("SELECT id, name FROM t").all()).toEqual([{ id: 1, name: "a" }]);
      });
    },
    { tags },
  );

  test(
    "preserves WITHOUT ROWID, STRICT and generated column tables",
    () => {
      const input = [
        "CREATE TABLE kv (k TEXT PRIMARY KEY, v TEXT) WITHOUT ROWID;",
        "CREATE TABLE strict_t (id INTEGER PRIMARY KEY, name TEXT NOT NULL) STRICT;",
        "CREATE TABLE gen_t (id INTEGER PRIMARY KEY, a INTEGER, b INTEGER GENERATED ALWAYS AS (a * 2) STORED);",
        "INSERT INTO kv (k, v) VALUES ('a', '1');",
        "INSERT INTO strict_t (id, name) VALUES (1, 'x');",
        "INSERT INTO gen_t (id, a) VALUES (1, 5);",
      ].join("\n");

      const reordered = reorder(input);
      withDb(reordered, (db) => {
        expect(db.query("SELECT k, v FROM kv").all()).toEqual([{ k: "a", v: "1" }]);
        expect(db.query("SELECT id, name FROM strict_t").all()).toEqual([{ id: 1, name: "x" }]);
        expect(db.query("SELECT id, a, b FROM gen_t").all()).toEqual([{ id: 1, a: 5, b: 10 }]);
      });
    },
    { tags },
  );

  test(
    "orders composite foreign keys parent-first",
    () => {
      const input = [
        "CREATE TABLE child (id INTEGER PRIMARY KEY, pa INTEGER, pb INTEGER, FOREIGN KEY (pa, pb) REFERENCES parent(a, b));",
        "INSERT INTO child (id, pa, pb) VALUES (1, 1, 2);",
        "CREATE TABLE parent (a INTEGER, b INTEGER, PRIMARY KEY (a, b));",
        "INSERT INTO parent (a, b) VALUES (1, 2);",
      ].join("\n");

      const reordered = reorder(input);
      const statements = statementsOf(reordered);
      expect(indexOfStatement(statements, /^INSERT INTO\s+parent\b/i)).toBeLessThan(
        indexOfStatement(statements, /^INSERT INTO\s+child\b/i),
      );

      withDb(reordered, (db) => {
        expect(db.query("SELECT a, b FROM parent").all()).toEqual([{ a: 1, b: 2 }]);
        expect(db.query("SELECT id, pa, pb FROM child").all()).toEqual([{ id: 1, pa: 1, pb: 2 }]);
        expect(foreignKeysOf(db, "child")).toEqual([
          { table: "parent", from: "pa", to: "a" },
          { table: "parent", from: "pb", to: "b" },
        ]);
      });
    },
    { tags },
  );

  test(
    "preserves ON DELETE CASCADE foreign key actions",
    () => {
      const input = [
        "CREATE TABLE child (id INTEGER PRIMARY KEY, parent_id INTEGER REFERENCES parent(id) ON DELETE CASCADE);",
        "INSERT INTO child (id, parent_id) VALUES (1, 1);",
        "CREATE TABLE parent (id INTEGER PRIMARY KEY);",
        "INSERT INTO parent (id) VALUES (1);",
      ].join("\n");

      const reordered = reorder(input);
      const statements = statementsOf(reordered);
      expect(indexOfStatement(statements, /^INSERT INTO\s+parent\b/i)).toBeLessThan(
        indexOfStatement(statements, /^INSERT INTO\s+child\b/i),
      );

      withDb(reordered, (db) => {
        expect(db.query("SELECT id, parent_id FROM child").all()).toEqual([
          { id: 1, parent_id: 1 },
        ]);
        db.run("DELETE FROM parent WHERE id = 1");
        expect(db.query("SELECT id FROM child").all()).toEqual([]);
      });
    },
    { tags },
  );

  test(
    "reads the referenced table across comments and newlines",
    () => {
      const input = [
        "CREATE TABLE child (",
        "  id INTEGER PRIMARY KEY,",
        "  parent_id INTEGER REFERENCES",
        "    -- comment between REFERENCES and the table name",
        "    parent (id)",
        ");",
        "INSERT INTO child (id, parent_id) VALUES (1, 1);",
        "CREATE TABLE parent (id INTEGER PRIMARY KEY);",
        "INSERT INTO parent (id) VALUES (1);",
      ].join("\n");

      const reordered = reorder(input);
      const statements = statementsOf(reordered);
      expect(indexOfStatement(statements, /^INSERT INTO\s+parent\b/i)).toBeLessThan(
        indexOfStatement(statements, /^INSERT INTO\s+child\b/i),
      );

      withDb(reordered, (db) => {
        expect(db.query("SELECT id, parent_id FROM child").all()).toEqual([
          { id: 1, parent_id: 1 },
        ]);
        expect(foreignKeysOf(db, "child")).toEqual([
          { table: "parent", from: "parent_id", to: "id" },
        ]);
      });
    },
    { tags },
  );

  test(
    "keeps a table whose referenced parent is missing from the dump",
    () => {
      const input = [
        "CREATE TABLE child (id INTEGER PRIMARY KEY, parent_id INTEGER REFERENCES missing_parent(id));",
        "INSERT INTO child (id, parent_id) VALUES (1, 1);",
      ].join("\n");

      const reordered = reorder(input);
      const statements = statementsOf(reordered);
      expect(indexOfStatement(statements, /^CREATE TABLE\s+child\b/i)).toBeGreaterThanOrEqual(0);
      expect(indexOfStatement(statements, /^INSERT INTO\s+child\b/i)).toBeGreaterThanOrEqual(0);

      withDb(
        reordered,
        (db) => {
          expect(db.query("SELECT id, parent_id FROM child").all()).toEqual([
            { id: 1, parent_id: 1 },
          ]);
        },
        { foreignKeys: false },
      );
      expect(() => execute(reordered)).toThrow(/no such table: main\.missing_parent/);

      const mixed = [
        "CREATE TABLE child (id INTEGER PRIMARY KEY, real_id INTEGER REFERENCES real_parent(id), missing_id INTEGER REFERENCES missing_parent(id));",
        "INSERT INTO child (id, real_id, missing_id) VALUES (1, 1, 1);",
        "CREATE TABLE real_parent (id INTEGER PRIMARY KEY);",
        "INSERT INTO real_parent (id) VALUES (1);",
      ].join("\n");
      const mixedReordered = reorder(mixed);
      const mixedStatements = statementsOf(mixedReordered);
      expect(indexOfStatement(mixedStatements, /^INSERT INTO\s+real_parent\b/i)).toBeLessThan(
        indexOfStatement(mixedStatements, /^INSERT INTO\s+child\b/i),
      );
      withDb(
        mixedReordered,
        (db) => {
          expect(db.query("SELECT id, real_id, missing_id FROM child").all()).toEqual([
            { id: 1, real_id: 1, missing_id: 1 },
          ]);
        },
        { foreignKeys: false },
      );
    },
    { tags },
  );

  test(
    "preserves other statements such as UPDATE and DELETE",
    () => {
      const input = [
        "CREATE TABLE t (id INTEGER PRIMARY KEY, name TEXT);",
        "INSERT INTO t (id, name) VALUES (1, 'a');",
        "INSERT INTO t (id, name) VALUES (2, 'b');",
        "UPDATE t SET name = 'updated' WHERE id = 1;",
        "DELETE FROM t WHERE id = 2;",
      ].join("\n");

      const reordered = reorder(input);
      withDb(reordered, (db) => {
        expect(db.query("SELECT id, name FROM t ORDER BY id").all()).toEqual([
          { id: 1, name: "updated" },
        ]);
      });
    },
    { tags },
  );

  test(
    "emits phases in order and is idempotent on a complex dump",
    () => {
      const input = [
        "PRAGMA defer_foreign_keys=TRUE;",
        "CREATE TABLE a_child (id INTEGER PRIMARY KEY, parent_id INTEGER REFERENCES b_parent(id));",
        "INSERT INTO a_child (id, parent_id) VALUES (1, 1);",
        "CREATE TABLE b_parent (id INTEGER PRIMARY KEY);",
        "INSERT INTO b_parent (id) VALUES (1);",
        "CREATE TABLE items (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT);",
        "INSERT INTO items (name) VALUES ('one');",
        "DELETE FROM sqlite_sequence;",
        'INSERT INTO "sqlite_sequence" ("name","seq") VALUES(\'items\',2);',
        "ANALYZE sqlite_schema;",
        "INSERT INTO \"sqlite_stat1\" VALUES('items','idx','1');",
        "CREATE INDEX a_child_parent_idx ON a_child (parent_id);",
        "CREATE VIEW child_parent AS SELECT c.id AS child_id, p.id AS parent_id FROM a_child c JOIN b_parent p ON p.id = c.parent_id;",
        "CREATE TRIGGER items_audit AFTER INSERT ON items BEGIN",
        "  INSERT INTO audit (item_id) VALUES (NEW.id);",
        "END;",
        "CREATE TABLE audit (id INTEGER PRIMARY KEY AUTOINCREMENT, item_id INTEGER);",
      ].join("\n");

      const reordered = reorder(input);
      const statements = statementsOf(reordered);
      const pragma = indexOfStatement(statements, /^PRAGMA\b/i);
      const lastCreateTable = lastIndexOfStatement(statements, /^CREATE TABLE/i);
      const analyze = indexOfStatement(statements, /^ANALYZE\b/i);
      const firstAppInsert = indexOfStatement(
        statements,
        /^INSERT INTO\s+(?:a_child|b_parent|items)\b/i,
      );
      const lastAppInsert = lastIndexOfStatement(
        statements,
        /^INSERT INTO\s+(?:a_child|b_parent|items)\b/i,
      );
      const deleteSequence = indexOfStatement(
        statements,
        /^DELETE FROM\s+(?:"sqlite_sequence"|sqlite_sequence)(?=\s|\(|$)/i,
      );
      const sequenceInsert = indexOfStatement(
        statements,
        /^INSERT INTO\s+(?:"sqlite_sequence"|sqlite_sequence)(?=\s|\(|$)/i,
      );
      const statInsert = indexOfStatement(statements, /^INSERT INTO\s+"?sqlite_stat1"?/i);
      const index = indexOfStatement(statements, /^CREATE INDEX/i);
      const view = indexOfStatement(statements, /^CREATE VIEW/i);
      const trigger = indexOfStatement(statements, /^CREATE TRIGGER/i);

      expect(pragma).toBeLessThan(lastCreateTable);
      expect(lastCreateTable).toBeLessThan(analyze);
      expect(analyze).toBeLessThan(firstAppInsert);
      expect(lastAppInsert).toBeLessThan(deleteSequence);
      expect(deleteSequence).toBeLessThan(sequenceInsert);
      expect(sequenceInsert).toBeLessThan(statInsert);
      expect(statInsert).toBeLessThan(index);
      expect(index).toBeLessThan(view);
      expect(view).toBeLessThan(trigger);

      withDb(reordered, (db) => {
        expect(db.query("SELECT id, parent_id FROM a_child").all()).toEqual([
          { id: 1, parent_id: 1 },
        ]);
        expect(db.query("SELECT id FROM b_parent").all()).toEqual([{ id: 1 }]);
        expect(db.query("SELECT id, name FROM items").all()).toEqual([{ id: 1, name: "one" }]);
        expect(db.query("SELECT child_id, parent_id FROM child_parent").all()).toEqual([
          { child_id: 1, parent_id: 1 },
        ]);
      });
    },
    { tags },
  );
});

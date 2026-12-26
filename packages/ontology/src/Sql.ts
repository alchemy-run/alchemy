/**
 * An ontology in a SQL database: a table per kind of thing, a column or a
 * pair table per property, a view per computed class, and every expression
 * answered by a query.
 *
 * ```typescript
 * import * as OntologySql from "@alchemy.run/ontology/Sql";
 * ```
 *
 * @module
 */
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { SqlClient } from "effect/sql/SqlClient";
import type { Violation } from "./Evaluate.ts";
import {
  type ClassExpression,
  type ClassInput,
  domainOf,
  type PropertyExpression,
  rangeOf,
  satisfies,
  termOf,
  toClass,
} from "./Expression.ts";
import {
  arrayOf,
  bind,
  columnType,
  compile,
  type Compiled,
  type Dialect,
  inline,
  type Query,
  quoted,
  render,
  type Slots,
  slots,
  statements,
  type ValueType,
} from "./SqlCompile.ts";
import {
  type Change,
  NotListable,
  ofTerms,
  type Store as OntologyStore,
  StoreError,
} from "./Store.ts";
import type { Ontology, StoreKey, Terms } from "./Vocabulary.ts";

export type { Dialect } from "./SqlCompile.ts";

/**
 * The ontology cannot be kept in this database: its client speaks a dialect
 * there is no compiler for, or two of its terms would share a table.
 */
export class NotCompilable extends Data.TaggedError("NotCompilable")<{
  readonly message: string;
}> {}

/**
 * The statements that make an ontology's tables, indexes and views, for a
 * migration file. Every one is safe to run again.
 *
 * **Example:** The bank's schema for Postgres
 * ```typescript
 * OntologySql.ddl(BankOntology, "postgres");
 * // CREATE TABLE IF NOT EXISTS "account" ("id" TEXT NOT NULL, "_declared" INTEGER NOT NULL DEFAULT 0,
 * //   "held_by" TEXT, "balance" BIGINT, PRIMARY KEY ("id"))
 * // CREATE OR REPLACE VIEW "overdrawn" AS SELECT …
 * ```
 */
export const ddl = (ontology: Terms, dialect: Dialect): ReadonlyArray<string> =>
  statements(compile(ontology, dialect)).map((statement) => render(statement, dialect));

/**
 * The query that lists a class's individuals, as rows of one column, `id`.
 * `undefined` when they cannot be listed, or SQL cannot state the class.
 *
 * **Example:** The overdrawn accounts, as SQL
 * ```typescript
 * OntologySql.select(BankOntology, Overdrawn, "postgres");
 * ```
 */
export const select = (
  ontology: Terms,
  expression: ClassInput<any>,
  dialect: Dialect,
): string | undefined => {
  const query = compile(ontology, dialect).members(toClass(expression));
  return query === undefined || query.problems.length > 0 ? undefined : render(query.sql, dialect);
};

/** Marks a whole number a column holds that no JavaScript number is, with its digits. */
const Inexact: unique symbol = Symbol("Inexact");
const inexact = (text: string) => ({ [Inexact]: text });
const lostIn = (value: unknown): string | undefined =>
  typeof value === "object" && value !== null && Inexact in value
    ? (value as { readonly [Inexact]: string })[Inexact]
    : undefined;

/** Each row as what was stated, or the failure that names a number that cannot be read exactly. */
const decoded = <A>(
  rows: ReadonlyArray<Row>,
  read: (row: Row) => A,
): Effect.Effect<ReadonlyArray<A>, StoreError> =>
  Effect.suspend(() => {
    const out = rows.map(read);
    const lost = out
      .flatMap((one): ReadonlyArray<unknown> => (Array.isArray(one) ? one : [one]))
      .map(lostIn)
      .find((text) => text !== undefined);
    return lost === undefined
      ? Effect.succeed(out)
      : Effect.fail(
          new StoreError({
            message: `The whole number ${lost} is past what a number holds exactly (${Number.MAX_SAFE_INTEGER}).`,
          }),
        );
  });

/** A value as it comes back from a column, as the value that was stated. */
const decode = (value: unknown, type: ValueType): unknown => {
  switch (type) {
    case "integer":
    case "decimal":
      // Postgres hands a BIGINT back as text. A number keeps 53 bits of one: past
      // that it would come back as a different number, so it is refused.
      if (typeof value === "bigint" || (typeof value === "string" && /^-?\d+$/.test(value))) {
        const n = Number(value);
        return Number.isSafeInteger(n) ? n : inexact(String(value));
      }
      return typeof value === "string" ? Number(value) : value;
    case "boolean":
      return value === true || value === 1 || value === "1" || value === "t" || value === "true";
    case "json":
      return typeof value === "string" ? JSON.parse(value) : value;
    case "string":
      return value;
  }
};

/**
 * A store that keeps an ontology's facts in the SQL database of the
 * `SqlClient` it is given, and answers every expression with a query. It
 * speaks Postgres and SQLite, so it runs on any database either reaches:
 * Neon, PlanetScale Postgres, RDS, Cloud SQL, D1, Turso, a Durable Object.
 *
 * On first use it makes the tables and views that are missing and adds the
 * columns of properties added since. It never drops or changes a column.
 * Pass `setup: false` to manage the schema with migrations made from
 * `OntologySql.ddl`.
 *
 * ### Keeping an ontology in a database
 * **Example:** The bank's facts in Postgres
 * ```typescript
 * import * as OntologySql from "@alchemy.run/ontology/Sql";
 * import * as SQL from "@alchemy.run/sql/Postgres";
 *
 * const BankStore = OntologySql.Store(BankOntology).pipe(
 *   Layer.provide(SQL.PostgresLayer({ url: hyperdrive.connectionString })),
 * );
 * ```
 *
 * ### What a query cannot state
 * A schema check with no SQL form (a `Schema.filter` over a function, a
 * pattern) fails the read with a `StoreError` that names it. Nothing is
 * answered approximately.
 *
 * @layer
 * @provides Ontology.Store
 */
export const Store = <Name extends string>(
  ontology: Ontology<Name, any>,
  options: {
    /**
     * Make missing tables, columns and views on first use.
     * @default true
     */
    readonly setup?: boolean;
  } = {},
): Layer.Layer<StoreKey<Name>, NotCompilable, SqlClient> =>
  Layer.effect(
    ontology.Store,
    Effect.gen(function* () {
      const sql = yield* SqlClient;
      const dialect = dialectOf(sql);
      if (dialect === undefined) {
        return yield* new NotCompilable({
          message: `The ontology ${termOf(ontology).name} has a compiler for Postgres, MySQL and SQLite, and the SqlClient speaks none of them.`,
        });
      }
      const compiled = compile(ontology, dialect);
      if (compiled.problems.length > 0) {
        return yield* new NotCompilable({
          message: `The ontology ${termOf(ontology).name} cannot be laid out in tables: ${compiled.problems.join("; ")}.`,
        });
      }
      return yield* make(compiled, executorOf(sql, dialect), options.setup ?? true);
    }),
  );

const failed = (message: string) => (cause: unknown) => new StoreError({ message, cause });
const refusedTransaction = failed("The database refused a transaction.");

type Row = Record<string, unknown>;

/** The writes of a store. */
type Writes = Pick<OntologyStore, "assert" | "retract" | "declare" | "undeclare">;

/**
 * Another way to keep the facts the queries read: the statements that make
 * it, and the writes into it. The tables the queries name must then exist
 * as relations of the same names and columns.
 *
 * @internal
 */
export interface Keeping {
  readonly setup: ReadonlyArray<string>;
  readonly writes: (tools: {
    readonly run: (text: string) => Effect.Effect<ReadonlyArray<Row>, StoreError>;
    readonly literal: (value: unknown, type: ValueType) => Effect.Effect<string, StoreError>;
  }) => Writes & Partial<Pick<OntologyStore, "apply">>;
}

/** @internal */
export const dialectOf = (sql: SqlClient): Dialect | undefined =>
  sql.onDialectOrElse({
    pg: (): Dialect | undefined => "postgres",
    mysql: (): Dialect | undefined => "mysql",
    sqlite: (): Dialect | undefined => "sqlite",
    orElse: (): Dialect | undefined => undefined,
  });

/**
 * What runs a store's statements: a `SqlClient`, or whatever else speaks
 * the dialect the ontology was compiled for.
 *
 * @internal
 */
export interface Executor {
  readonly run: (
    text: string,
    params?: ReadonlyArray<unknown>,
  ) => Effect.Effect<ReadonlyArray<Row>, StoreError>;
  /**
   * How many of a statement's values may be sent beside its text, as
   * parameters; left out, none are. Its text is then the same from one call
   * to the next, which a database that keeps the statements it has seen
   * needs. A statement with more values has them written into its text.
   */
  readonly binds?: number;
  /** Run statements as one, where the engine can. */
  readonly transaction: <A>(effect: Effect.Effect<A, StoreError>) => Effect.Effect<A, StoreError>;
  /** Run a store's setup statements together, where the engine changes its schema that way. */
  readonly setup?: (texts: ReadonlyArray<string>) => Effect.Effect<void, StoreError>;
}

/** @internal */
export const executorOf = (sql: SqlClient, dialect: Dialect): Executor => ({
  run: (text, params) =>
    sql
      .unsafe<Row>(render(text, dialect), params)
      .pipe(Effect.mapError(failed(`The database refused: ${text}`))),
  // Postgres plans a statement it has seen once, and the SQLite clients keep each
  // statement they prepare. D1 and a Durable Object take 100 values a statement.
  binds: dialect === "sqlite" ? 100 : dialect === "postgres" || dialect === "mysql" ? 30_000 : 0,
  transaction: (effect) =>
    // D1 has no transaction a client can hold open: its statements run one by one.
    "~@effect/sql-d1/D1Client" in sql
      ? effect
      : sql
          .withTransaction(effect)
          .pipe(
            Effect.mapError((cause) =>
              cause._tag === "StoreError" ? cause : refusedTransaction(cause),
            ),
          ),
});

/**
 * How a setup statement is written for the database at hand. Aurora DSQL
 * speaks Postgres and makes an index only in the background, which it has
 * its own words for; it is known by its table of those jobs.
 *
 * @internal
 */
export const setupFor = (
  dialect: Dialect,
  run: (text: string) => Effect.Effect<ReadonlyArray<Row>, StoreError>,
): Effect.Effect<(statement: string) => string, StoreError> =>
  dialect !== "postgres"
    ? Effect.succeed((statement) => statement)
    : Effect.map(
        run(
          `SELECT 1 AS dsql FROM information_schema.tables WHERE table_schema = 'sys' AND table_name = 'jobs'`,
        ),
        (rows) => (statement) =>
          rows.length === 0
            ? statement
            : statement.replace(
                /^CREATE INDEX IF NOT EXISTS /,
                "CREATE INDEX ASYNC IF NOT EXISTS ",
              ),
      );

/** @internal */
export const make = Effect.fn(function* (
  compiled: Compiled,
  sql: Executor,
  withSetup: boolean,
  keeping?: Keeping,
) {
  const { dialect } = compiled;
  const run = (text: string) => sql.run(text);

  /** Where a statement's values are kept, when they are sent beside its text. */
  const beside = (): Slots | undefined => ((sql.binds ?? 0) > 0 ? slots() : undefined);
  /** Whether many values are sent as one array, so a statement's text does not grow with them. */
  const arrays = dialect === "postgres" && (sql.binds ?? 0) > 0;
  /** Run a statement, with the values kept out of its text. */
  const sent = (text: string, kept: Slots | undefined) => {
    if (kept === undefined) return run(text);
    const bound = bind(text, kept, dialect);
    return bound.params.length > (sql.binds ?? 0)
      ? run(inline(text, kept))
      : sql.run(bound.text, bound.params);
  };

  /** Run a query, unless SQL could not state part of it. */
  const ask = (query: Query, kept?: Slots) =>
    query.problems.length > 0
      ? Effect.fail(new StoreError({ message: `SQL cannot state ${query.problems.join(", ")}.` }))
      : sent(query.sql, kept);

  // Tables, columns added since, and views: each statement is safe to run again.
  const setup = yield* Effect.cached(
    !withSetup
      ? Effect.void
      : keeping !== undefined
        ? Effect.flatMap(setupFor(dialect, run), (written) =>
            sql.setup !== undefined
              ? sql.setup(keeping.setup.map(written))
              : Effect.forEach(keeping.setup, (statement) => run(written(statement)), {
                  discard: true,
                }),
          )
        : dialect === "spanner"
          ? Effect.suspend(() => {
              // Spanner changes its schema as one operation: the tables, the columns
              // added since, then the indexes and views that read them.
              const all = statements(compiled);
              const isTable = (statement: string) => statement.startsWith("CREATE TABLE");
              const batch = [
                ...all.filter(isTable),
                ...compiled.tables.flatMap((table) =>
                  table.columns
                    .filter((column) => column.name !== "_declared")
                    .map(
                      (column) =>
                        `ALTER TABLE ${quoted(table.name)} ADD COLUMN IF NOT EXISTS ${quoted(column.name)} ${columnType(column.type, dialect)}`,
                    ),
                ),
                ...all.filter((statement) => !isTable(statement)),
              ];
              return sql.setup !== undefined
                ? sql.setup(batch)
                : Effect.forEach(batch, run, { discard: true });
            })
          : Effect.gen(function* () {
              // The tables, then the columns added since, then the indexes and views that read them.
              const written = yield* setupFor(dialect, run);
              const all = statements(compiled);
              const isTable = (statement: string) => statement.startsWith("CREATE TABLE");
              for (const statement of all.filter(isTable)) yield* run(written(statement));
              for (const table of compiled.tables) {
                const named = `'${table.name.replaceAll("'", "''")}'`;
                const present =
                  dialect === "sqlite"
                    ? new Set(
                        (yield* run(`SELECT name FROM pragma_table_info(${named})`)).map((row) =>
                          String(row.name),
                        ),
                      )
                    : dialect === "mysql"
                      ? new Set(
                          (yield* run(
                            `SELECT column_name AS name FROM information_schema.columns WHERE table_schema = DATABASE() AND table_name = ${named}`,
                          )).map((row) => String(row.name)),
                        )
                      : undefined;
                for (const column of table.columns) {
                  if (column.name === "_declared" || present?.has(column.name)) continue;
                  const indexed = table.indexed.includes(column.name);
                  yield* run(
                    `ALTER TABLE ${quoted(table.name)} ADD COLUMN ${dialect === "postgres" ? "IF NOT EXISTS " : ""}${quoted(column.name)} ${columnType(column.type, dialect, indexed)}`,
                  );
                  // MySQL's indexes are made with the table, which this column came after.
                  if (dialect === "mysql" && indexed) {
                    yield* run(
                      `CREATE INDEX ${quoted(`${table.name}_${column.name}`)} ON ${quoted(table.name)} (${quoted(column.name)})`,
                    );
                  }
                }
              }
              for (const statement of all.filter((one) => !isTable(one))) {
                yield* run(written(statement));
              }
            }),
  );
  const ready = <A, E>(effect: Effect.Effect<A, E>) => Effect.andThen(setup, effect);

  const literal = (value: unknown, type: ValueType, kept?: Slots) =>
    Effect.suspend(() => {
      const made = compiled.literal(value, type, kept);
      return made.problems.length > 0
        ? Effect.fail(new StoreError({ message: `SQL cannot keep ${made.problems.join(", ")}.` }))
        : Effect.succeed(made.sql);
    });

  // MySQL has no ON CONFLICT: a row whose key is taken is updated, or left as it is.
  // Spanner says it before the table: INSERT OR UPDATE, INSERT OR IGNORE.
  const insertInto = (taken: "UPDATE" | "IGNORE") =>
    dialect === "spanner" ? `INSERT OR ${taken} INTO` : "INSERT INTO";
  const orUpdate = (key: string, columns: ReadonlyArray<string>) =>
    dialect === "spanner"
      ? ""
      : dialect === "mysql"
        ? `ON DUPLICATE KEY UPDATE ${columns.map((column) => `${column} = VALUES(${column})`).join(", ")}`
        : `ON CONFLICT (${key}) DO UPDATE SET ${columns.map((column) => `${column} = excluded.${column}`).join(", ")}`;
  const orNothing = (key: string, column: string) =>
    dialect === "spanner"
      ? ""
      : dialect === "mysql"
        ? `ON DUPLICATE KEY UPDATE ${column} = ${column}`
        : `ON CONFLICT (${key}) DO NOTHING`;

  /**
   * The statements that make many writes, with the outcome of making them
   * in order: each table's rows are written by one statement.
   */
  const written = Effect.fn(function* (changes: ReadonlyArray<Change>) {
    // What is known of a column of a row once the writes are made.
    type Cell =
      | { readonly _tag: "Set"; readonly to: string }
      | { readonly _tag: "Cleared" }
      | { readonly _tag: "ClearedIf"; readonly among: Set<string> };
    interface Columns {
      readonly table: string;
      readonly id: ValueType;
      /** The type of each column written. */
      readonly types: Map<string, ValueType>;
      /** A row's cells by column, by the row's id. */
      readonly rows: Map<string, Map<string, Cell>>;
      /** What a column holds when it has no value. */
      readonly empty: Map<string, string>;
    }
    interface Pairs {
      readonly table: string;
      readonly subject: ValueType;
      readonly value: ValueType;
      /** By subject: whether its pairs were all taken back, and the pairs stated or taken back since. */
      readonly subjects: Map<string, { cleared: boolean; readonly values: Map<string, boolean> }>;
    }
    const held = beside();
    const columns = new Map<string, Columns>();
    const pairs = new Map<string, Pairs>();
    const declared = new Map<
      string,
      { readonly table: string; readonly id: ValueType; readonly ids: Map<string, boolean> }
    >();
    const of = <K, V>(map: Map<K, V>, key: K, make: () => V): V => {
      let found = map.get(key);
      if (found === undefined) map.set(key, (found = make()));
      return found;
    };
    const cellsOf = (
      table: string,
      key: ValueType,
      id: string,
      column: string,
      type: ValueType,
      empty: string,
    ) => {
      const kept = of(columns, table, () => ({
        table,
        id: key,
        types: new Map(),
        rows: new Map(),
        empty: new Map(),
      }));
      kept.empty.set(column, empty);
      kept.types.set(column, type);
      return of(kept.rows, id, () => new Map<string, Cell>());
    };

    for (const change of changes) {
      if (change._tag === "Declare" || change._tag === "Undeclare") {
        const where = compiled.declaredIn(change.class);
        if (where === undefined) {
          return yield* new StoreError({
            message: `${change.class.name} is computed from an expression: nothing can be said to be of it.`,
          });
        }
        const id = yield* literal(change.individual, where.id, held);
        const said = change._tag === "Declare";
        if (where._tag === "Kind") {
          cellsOf(quoted(where.table), where.id, id, `"_declared"`, "integer", "0").set(
            `"_declared"`,
            said ? { _tag: "Set", to: yield* literal(1, "integer", held) } : { _tag: "Cleared" },
          );
        } else {
          const table = quoted(where.table);
          of(declared, table, () => ({ table, id: where.id, ids: new Map() })).ids.set(id, said);
        }
        continue;
      }
      const storage = compiled.storageOf(change.property);
      if (storage._tag === "Column") {
        const column = quoted(storage.column.name);
        const id = yield* literal(change.subject, storage.id, held);
        const cells = cellsOf(
          quoted(storage.table),
          storage.id,
          id,
          column,
          storage.column.type,
          "NULL",
        );
        if (change._tag === "Assert") {
          cells.set(column, {
            _tag: "Set",
            to: yield* literal(change.value, storage.column.type, held),
          });
        } else if (change.value === undefined) {
          cells.set(column, { _tag: "Cleared" });
        } else {
          const value = yield* literal(change.value, storage.column.type, held);
          const cell = cells.get(column);
          if (cell === undefined) cells.set(column, { _tag: "ClearedIf", among: new Set([value]) });
          else if (cell._tag === "ClearedIf") cell.among.add(value);
          else if (cell._tag === "Set" && cell.to === value) cells.set(column, { _tag: "Cleared" });
        }
        continue;
      }
      const table = quoted(storage.table.table);
      const subject = yield* literal(change.subject, storage.table.subject, held);
      const kept = of(
        of(pairs, table, () => ({
          table,
          subject: storage.table.subject,
          value: storage.table.value,
          subjects: new Map(),
        })).subjects,
        subject,
        () => ({ cleared: false, values: new Map<string, boolean>() }),
      );
      if (change._tag === "Retract" && change.value === undefined) {
        kept.cleared = true;
        kept.values.clear();
        continue;
      }
      const value = yield* literal(change.value, storage.table.value, held);
      if (change._tag === "Assert") {
        // A functional property kept as pairs has one value: the new one replaces the rest.
        if (change.property.characteristics.includes("Functional")) {
          kept.cleared = true;
          kept.values.clear();
        }
        kept.values.set(value, true);
      } else if (kept.cleared) kept.values.delete(value);
      else kept.values.set(value, false);
    }

    const out: Array<string> = [];
    type Cells = ReadonlyArray<string>;
    // An array is one value however many rows it holds, so a statement takes many more.
    const most = arrays ? 10_000 : 500;
    /** One statement for as many rows as fit a statement a database takes. */
    const each = (
      rows: ReadonlyArray<Cells>,
      statement: (rows: ReadonlyArray<Cells>) => string,
    ) => {
      let from = 0;
      let size = 0;
      let values = 0;
      for (let i = 0; i < rows.length; i++) {
        // Postgres takes 65,535 values beside a statement's text.
        const length = rows[i]!.reduce((all, cell) => all + cell.length, 0);
        size += length;
        values += rows[i]!.length;
        if ((!arrays && (size > 48_000 || values > 20_000)) || i - from === most) {
          out.push(statement(rows.slice(from, i)));
          from = i;
          size = length;
          values = rows[i]!.length;
        }
      }
      if (from < rows.length) out.push(statement(rows.slice(from)));
    };
    /** Rows as a relation: one array a column on Postgres, a row of values each elsewhere. */
    const relation = (rows: ReadonlyArray<Cells>, types: ReadonlyArray<ValueType>) =>
      arrays && held !== undefined
        ? `SELECT * FROM unnest(${types
            .map((type, column) =>
              arrayOf(
                held,
                type,
                rows.map((row) => row[column]!),
              ),
            )
            .join(", ")})`
        : `VALUES ${rows.map((row) => `(${row.join(", ")})`).join(", ")}`;
    /** Whether a column is one of many values. */
    const among = (column: string, rows: ReadonlyArray<Cells>, type: ValueType) =>
      arrays && held !== undefined
        ? `${column} = ANY(${arrayOf(
            held,
            type,
            rows.map((row) => row[0]!),
          )})`
        : `${column} IN (${rows.map((row) => row[0]!).join(", ")})`;

    for (const { table, id: key, types, rows, empty } of columns.values()) {
      // Rows that set the same columns are written together.
      const sets = new Map<
        string,
        { readonly columns: ReadonlyArray<string>; readonly rows: Array<Cells> }
      >();
      const cleared = new Map<string, Array<Cells>>();
      const clearedIf = new Map<string, Array<Cells>>();
      for (const [id, cells] of rows) {
        const set: Array<readonly [string, string]> = [];
        for (const [column, cell] of cells) {
          if (cell._tag === "Set") set.push([column, cell.to]);
          else if (cell._tag === "Cleared") of(cleared, column, () => []).push([id]);
          else {
            of(clearedIf, column, () => []).push([
              `("id" = ${id} AND ${column} IN (${[...cell.among].join(", ")}))`,
            ]);
          }
        }
        if (set.length === 0) continue;
        set.sort(([one], [other]) => (one < other ? -1 : one > other ? 1 : 0));
        const names = set.map(([column]) => column);
        of(sets, names.join(", "), () => ({ columns: names, rows: [] })).rows.push([
          id,
          ...set.map(([, value]) => value),
        ]);
      }
      for (const group of sets.values()) {
        const typed = [key, ...group.columns.map((column) => types.get(column)!)];
        each(
          group.rows,
          (some) =>
            `${insertInto("UPDATE")} ${table} ("id", ${group.columns.join(", ")}) ${relation(some, typed)} ${orUpdate(`"id"`, group.columns)}`,
        );
      }
      for (const [column, ids] of cleared) {
        each(
          ids,
          (some) =>
            `UPDATE ${table} SET ${column} = ${empty.get(column)} WHERE ${among(`"id"`, some, key)}`,
        );
      }
      for (const [column, conditions] of clearedIf) {
        each(
          conditions,
          (some) => `UPDATE ${table} SET ${column} = NULL WHERE ${some.flat().join(" OR ")}`,
        );
      }
    }

    for (const { table, subject: ofSubject, value: ofValue, subjects } of pairs.values()) {
      const stated: Array<Cells> = [];
      const whole: Array<Cells> = [];
      const some: Array<Cells> = [];
      for (const [subject, { cleared, values }] of subjects) {
        const present: Array<string> = [];
        const absent: Array<string> = [];
        for (const [value, held] of values) (held ? present : absent).push(value);
        for (const value of present) stated.push([subject, value]);
        if (cleared && present.length === 0) whole.push([subject]);
        else if (cleared) {
          some.push([`(subject = ${subject} AND value NOT IN (${present.join(", ")}))`]);
        } else if (absent.length > 0) {
          some.push([`(subject = ${subject} AND value IN (${absent.join(", ")}))`]);
        }
      }
      // What is stated is written first, so where the statements are not one, a value is never missing.
      each(
        stated,
        (rows) =>
          `${insertInto("IGNORE")} ${table} (subject, value) ${relation(rows, [ofSubject, ofValue])} ${orNothing("subject, value", "subject")}`,
      );
      each(whole, (rows) => `DELETE FROM ${table} WHERE ${among("subject", rows, ofSubject)}`);
      each(some, (rows) => `DELETE FROM ${table} WHERE ${rows.flat().join(" OR ")}`);
    }

    for (const { table, id: key, ids } of declared.values()) {
      const said = [...ids].filter(([, held]) => held).map(([id]) => [id]);
      const unsaid = [...ids].filter(([, held]) => !held).map(([id]) => [id]);
      each(
        said,
        (rows) =>
          `${insertInto("IGNORE")} ${table} ("id") ${relation(rows, [key])} ${orNothing(`"id"`, `"id"`)}`,
      );
      each(unsaid, (rows) => `DELETE FROM ${table} WHERE ${among(`"id"`, rows, key)}`);
    }
    return { texts: out, held };
  });

  const apply = Effect.fn(function* (changes: ReadonlyArray<Change>) {
    const { texts, held } = yield* written(changes);
    if (texts.length === 1) yield* sent(texts[0]!, held);
    else if (texts.length > 1) {
      yield* sql.transaction(Effect.forEach(texts, (text) => sent(text, held), { discard: true }));
    }
  });

  const members = Effect.fn(function* (expression: ClassExpression) {
    const kept = beside();
    const query = compiled.members(expression, kept);
    if (query === undefined) return yield* NotListable.make({});
    const type = compiled.typeOf(expression);
    return yield* decoded(yield* ask(query, kept), (row) => decode(row.id, type));
  });

  const pairsWhere = Effect.fn(function* (
    property: PropertyExpression,
    column: "subject" | "value",
    is: unknown,
  ) {
    const types = {
      subject: compiled.typeOf(domainOf(property)),
      value: compiled.typeOf(rangeOf(property)),
    };
    const other = column === "subject" ? "value" : "subject";
    const kept = beside();
    const pairs = compiled.pairs(property, kept);
    const rows = yield* ask(
      {
        sql: `SELECT DISTINCT q.${other} AS found FROM (${pairs.sql}) q WHERE q.${column} = ${yield* literal(is, types[column], kept)}`,
        problems: pairs.problems,
      },
      kept,
    );
    return yield* decoded(rows, (row) => decode(row.found, types[other]));
  });

  const pairsOfMany = Effect.fn(function* (
    property: PropertyExpression,
    subjects: ReadonlyArray<unknown>,
  ) {
    if (subjects.length === 0) return [];
    const types = {
      subject: compiled.typeOf(domainOf(property)),
      value: compiled.typeOf(rangeOf(property)),
    };
    const kept = beside();
    const pairs = compiled.pairs(property, kept);
    const asked: Array<string> = [];
    for (const subject of subjects) asked.push(yield* literal(subject, types.subject, kept));
    const rows = yield* ask(
      {
        sql:
          `SELECT DISTINCT q.subject AS subject, q.value AS found FROM (${pairs.sql}) q WHERE ` +
          (arrays && kept !== undefined
            ? `q.subject = ANY(${arrayOf(kept, types.subject, asked)})`
            : `q.subject IN (${asked.join(", ")})`),
        problems: pairs.problems,
      },
      kept,
    );
    return yield* decoded(
      rows,
      (row) => [decode(row.subject, types.subject), decode(row.found, types.value)] as const,
    );
  });

  const hasEach = Effect.fn(function* (
    expressions: ReadonlyArray<ClassExpression>,
    individual: unknown,
  ) {
    // A datatype is checked here: no query states every schema.
    const asked = expressions.filter((expression) => expression._tag !== "Datatype");
    const kept = beside();
    const [row] =
      asked.length === 0 ? [] : yield* ask(compiled.hasEach(asked, individual, kept), kept);
    let next = 0;
    return expressions.map((expression) =>
      expression._tag === "Datatype"
        ? satisfies(expression.schema, individual)
        : Number(row?.[`ok${next++}`] ?? 0) === 1,
    );
  });

  const violations = Effect.gen(function* () {
    const found: Array<Violation> = [];
    const ontology = compiled.ontology;
    for (const cls of ontology.classes.values()) {
      const listed = compiled.members(cls);
      if (listed === undefined) continue;
      const type = compiled.typeOf(cls);
      const breaking = Effect.fn(function* (expression: ClassExpression, holds: boolean) {
        const condition = compiled.condition(expression, "v.id");
        const rows = yield* ask({
          sql: `SELECT v.id AS id FROM (${listed.sql}) v WHERE ${holds ? "" : "NOT "}(${condition.sql})`,
          problems: [...listed.problems, ...condition.problems],
        });
        return yield* decoded(rows, (row) => decode(row.id, type));
      });
      for (const required of cls.subClassOf) {
        for (const individual of yield* breaking(required, false)) {
          found.push({ term: cls.name, rule: "SubClassOf", individual, detail: [required] });
        }
      }
      for (const other of cls.disjointWith) {
        for (const individual of yield* breaking(other, true)) {
          found.push({ term: cls.name, rule: "DisjointClasses", individual, detail: [other] });
        }
      }
    }
    for (const property of ontology.properties.values()) {
      const pairs = compiled.pairs(property);
      const types = {
        subject: compiled.typeOf(property.domain),
        value: compiled.typeOf(property.range),
      };
      const rowsOf = Effect.fn(function* (rest: string) {
        const rows = yield* ask({
          sql: `SELECT v.subject AS subject, v.value AS value FROM (${pairs.sql}) v ${rest}`,
          problems: pairs.problems,
        });
        return yield* decoded(
          rows,
          (row) => [decode(row.subject, types.subject), decode(row.value, types.value)] as const,
        );
      });
      const said = (rule: Violation["rule"], individual: unknown, detail: ReadonlyArray<unknown>) =>
        found.push({ term: property.name, rule, individual, detail });
      const range = property.range;
      if (range._tag === "Datatype") {
        const condition = compiled.condition(range, "v.value");
        // A check SQL cannot state is made here, on every pair.
        const breaking =
          condition.problems.length === 0
            ? yield* rowsOf(`WHERE NOT (${condition.sql})`)
            : (yield* rowsOf("")).filter(([, value]) => !satisfies(range.schema, value));
        for (const [subject, value] of breaking) said("Range", subject, [value]);
      }
      const grouped = (rows: ReadonlyArray<readonly [unknown, unknown]>, by: 0 | 1) => {
        const groups = new Map<string, { key: unknown; rest: Array<unknown> }>();
        for (const row of rows) {
          const key = JSON.stringify(row[by]);
          const group = groups.get(key) ?? { key: row[by], rest: [] };
          group.rest.push(row[by === 0 ? 1 : 0]);
          groups.set(key, group);
        }
        return [...groups.values()];
      };
      for (const characteristic of property.characteristics) {
        if (characteristic === "Functional" || characteristic === "InverseFunctional") {
          const [key, other] =
            characteristic === "Functional" ? ["subject", "value"] : ["value", "subject"];
          const rows = yield* rowsOf(
            `WHERE v.${key} IN (SELECT w.${key} FROM (${pairs.sql}) w GROUP BY w.${key} HAVING COUNT(DISTINCT w.${other}) > 1)`,
          );
          for (const group of grouped(rows, characteristic === "Functional" ? 0 : 1)) {
            said(characteristic, group.key, group.rest);
          }
        } else if (characteristic === "Irreflexive") {
          for (const [subject, value] of yield* rowsOf("WHERE v.subject = v.value")) {
            said("Irreflexive", subject, [value]);
          }
        } else if (characteristic === "Asymmetric") {
          const rows = yield* rowsOf(
            `WHERE EXISTS (SELECT 1 FROM (${pairs.sql}) w WHERE w.subject = v.value AND w.value = v.subject)`,
          );
          for (const [subject, value] of rows) said("Asymmetric", subject, [value]);
        }
      }
    }
    return found as ReadonlyArray<Violation>;
  });

  const own = keeping?.writes({ run, literal: (value, type) => literal(value, type) });
  const store: Parameters<typeof ofTerms>[0] = {
    ...(own !== undefined
      ? {
          ...(own.apply !== undefined
            ? { apply: (changes: ReadonlyArray<Change>) => ready(own.apply!(changes)) }
            : {}),
          assert: (property, subject, value) => ready(own.assert(property, subject, value)),
          retract: (property, subject, value) => ready(own.retract(property, subject, value)),
          declare: (cls, individual) => ready(own.declare(cls, individual)),
          undeclare: (cls, individual) => ready(own.undeclare(cls, individual)),
        }
      : {
          apply: (changes) => ready(apply(changes)),
          assert: (property, subject, value) =>
            ready(apply([{ _tag: "Assert", property, subject, value }])),
          retract: (property, subject, value) =>
            ready(apply([{ _tag: "Retract", property, subject, value }])),
          declare: (cls, individual) => ready(apply([{ _tag: "Declare", class: cls, individual }])),
          undeclare: (cls, individual) =>
            ready(apply([{ _tag: "Undeclare", class: cls, individual }])),
        }),
    members: (expression) => {
      const asked = members(expression);
      return ready(asked);
    },
    has: (expression, individual) =>
      expression._tag === "Datatype"
        ? Effect.sync(() => satisfies(expression.schema, individual))
        : ready(
            Effect.suspend(() => {
              const kept = beside();
              return Effect.map(
                ask(compiled.has(expression, individual, kept), kept),
                (rows) => Number(rows[0]?.ok ?? 0) === 1,
              );
            }),
          ),
    hasEach: (expressions, individual) => ready(hasEach(expressions, individual)),
    pairs: (property, subjects) => ready(pairsOfMany(property, subjects)),
    values: (property, subject) => ready(pairsWhere(property, "subject", subject)),
    subjects: (property, value) => ready(pairsWhere(property, "value", value)),
    violations: ready(violations),
  };
  return ofTerms(store);
});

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
  type NamedProperty,
  type PropertyExpression,
  rangeOf,
  satisfies,
  termOf,
  toClass,
} from "./Expression.ts";
import {
  columnType,
  compile,
  type Compiled,
  type Dialect,
  type Query,
  quoted,
  render,
  statements,
  type ValueType,
} from "./SqlCompile.ts";
import { NotListable, ofTerms, type Store as OntologyStore, StoreError } from "./Store.ts";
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
  }) => Writes;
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
  readonly run: (text: string) => Effect.Effect<ReadonlyArray<Row>, StoreError>;
  /** Run statements as one, where the engine can. */
  readonly transaction: <A>(effect: Effect.Effect<A, StoreError>) => Effect.Effect<A, StoreError>;
  /** Run a store's setup statements together, where the engine changes its schema that way. */
  readonly setup?: (texts: ReadonlyArray<string>) => Effect.Effect<void, StoreError>;
}

/** @internal */
export const executorOf = (sql: SqlClient, dialect: Dialect): Executor => ({
  run: (text) =>
    sql
      .unsafe<Row>(render(text, dialect))
      .pipe(Effect.mapError(failed(`The database refused: ${text}`))),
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
  const run = sql.run;

  /** Run a query, unless SQL could not state part of it. */
  const ask = (query: Query) =>
    query.problems.length > 0
      ? Effect.fail(new StoreError({ message: `SQL cannot state ${query.problems.join(", ")}.` }))
      : run(query.sql);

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

  const literal = (value: unknown, type: ValueType) =>
    Effect.suspend(() => {
      const made = compiled.literal(value, type);
      return made.problems.length > 0
        ? Effect.fail(new StoreError({ message: `SQL cannot keep ${made.problems.join(", ")}.` }))
        : Effect.succeed(made.sql);
    });

  // MySQL has no ON CONFLICT: a row whose key is taken is updated, or left as it is.
  // Spanner says it before the table: INSERT OR UPDATE, INSERT OR IGNORE.
  const insertInto = (taken: "UPDATE" | "IGNORE") =>
    dialect === "spanner" ? `INSERT OR ${taken} INTO` : "INSERT INTO";
  const orUpdate = (key: string, column: string, to?: string) =>
    dialect === "spanner"
      ? ""
      : dialect === "mysql"
        ? `ON DUPLICATE KEY UPDATE ${column} = ${to ?? `VALUES(${column})`}`
        : `ON CONFLICT (${key}) DO UPDATE SET ${column} = ${to ?? `excluded.${column}`}`;
  const orNothing = (key: string, column: string) =>
    dialect === "spanner"
      ? ""
      : dialect === "mysql"
        ? `ON DUPLICATE KEY UPDATE ${column} = ${column}`
        : `ON CONFLICT (${key}) DO NOTHING`;

  const assert = Effect.fn(function* (property: NamedProperty, subject: unknown, value: unknown) {
    const storage = compiled.storageOf(property);
    if (storage._tag === "Column") {
      const column = quoted(storage.column.name);
      const id = yield* literal(subject, storage.id);
      const v = yield* literal(value, storage.column.type);
      yield* run(
        `${insertInto("UPDATE")} ${quoted(storage.table)} ("id", ${column}) VALUES (${id}, ${v}) ${orUpdate(`"id"`, column)}`,
      );
      return;
    }
    const table = quoted(storage.table.table);
    const s = yield* literal(subject, storage.table.subject);
    const v = yield* literal(value, storage.table.value);
    const insert = run(
      `${insertInto("IGNORE")} ${table} (subject, value) VALUES (${s}, ${v}) ${orNothing("subject, value", "subject")}`,
    );
    // A functional property kept as pairs has one value: the new one replaces the rest.
    // It is written first, so where the two statements are not one, a value is never missing.
    yield* property.characteristics.includes("Functional")
      ? sql.transaction(
          Effect.andThen(
            insert,
            run(`DELETE FROM ${table} WHERE subject = ${s} AND value <> ${v}`),
          ),
        )
      : insert;
  });

  const retract = Effect.fn(function* (property: NamedProperty, subject: unknown, value?: unknown) {
    const storage = compiled.storageOf(property);
    if (storage._tag === "Column") {
      const column = quoted(storage.column.name);
      const id = yield* literal(subject, storage.id);
      const only =
        value === undefined ? "" : ` AND ${column} = ${yield* literal(value, storage.column.type)}`;
      yield* run(`UPDATE ${quoted(storage.table)} SET ${column} = NULL WHERE "id" = ${id}${only}`);
      return;
    }
    const s = yield* literal(subject, storage.table.subject);
    const only =
      value === undefined ? "" : ` AND value = ${yield* literal(value, storage.table.value)}`;
    yield* run(`DELETE FROM ${quoted(storage.table.table)} WHERE subject = ${s}${only}`);
  });

  const declare = (said: boolean) =>
    Effect.fn(function* (cls: Parameters<OntologyStore["declare"]>[0], individual: unknown) {
      const where = compiled.declaredIn(cls);
      if (where === undefined) {
        return yield* new StoreError({
          message: `${cls.name} is computed from an expression: nothing can be said to be of it.`,
        });
      }
      const id = yield* literal(individual, where.id);
      const table = quoted(where.table);
      if (where._tag === "Kind") {
        yield* run(
          said
            ? `${insertInto("UPDATE")} ${table} ("id", "_declared") VALUES (${id}, 1) ${orUpdate(`"id"`, `"_declared"`, "1")}`
            : `UPDATE ${table} SET "_declared" = 0 WHERE "id" = ${id}`,
        );
      } else {
        yield* run(
          said
            ? `${insertInto("IGNORE")} ${table} ("id") VALUES (${id}) ${orNothing(`"id"`, `"id"`)}`
            : `DELETE FROM ${table} WHERE "id" = ${id}`,
        );
      }
    });

  const members = Effect.fn(function* (expression: ClassExpression) {
    const query = compiled.members(expression);
    if (query === undefined) return yield* NotListable.make({});
    const type = compiled.typeOf(expression);
    return yield* decoded(yield* ask(query), (row) => decode(row.id, type));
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
    const pairs = compiled.pairs(property);
    const rows = yield* ask({
      sql: `SELECT DISTINCT q.${other} AS found FROM (${pairs.sql}) q WHERE q.${column} = ${yield* literal(is, types[column])}`,
      problems: pairs.problems,
    });
    return yield* decoded(rows, (row) => decode(row.found, types[other]));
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

  const writes: Writes = keeping?.writes({ run, literal }) ?? {
    assert,
    retract,
    declare: declare(true),
    undeclare: declare(false),
  };
  const store: OntologyStore = {
    assert: (property, subject, value) => ready(writes.assert(property, subject, value)),
    retract: (property, subject, value) => ready(writes.retract(property, subject, value)),
    declare: (cls, individual) => ready(writes.declare(cls, individual)),
    undeclare: (cls, individual) => ready(writes.undeclare(cls, individual)),
    members: (expression) => {
      const asked = members(expression);
      return ready(asked);
    },
    has: (expression, individual) =>
      expression._tag === "Datatype"
        ? Effect.sync(() => satisfies(expression.schema, individual))
        : ready(
            Effect.map(
              ask(compiled.has(expression, individual)),
              (rows) => Number(rows[0]?.ok ?? 0) === 1,
            ),
          ),
    values: (property, subject) => ready(pairsWhere(property, "subject", subject)),
    subjects: (property, value) => ready(pairsWhere(property, "value", value)),
    violations: ready(violations),
  };
  return ofTerms(store);
});

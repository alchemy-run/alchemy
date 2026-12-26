/**
 * An ontology in a lake: one table that is only ever appended to, a row
 * per statement, and everything else a view over it. It is the layout for
 * Apache Iceberg and any other store written by a stream, where a row,
 * once written, is not changed.
 *
 * The views are the tables `@alchemy.run/ontology/Sql` keeps, under the
 * same names and columns, and its view per computed class. A property
 * added later is a new view: the table never changes shape.
 *
 * ```typescript
 * import * as Lake from "@alchemy.run/ontology/Lake";
 * ```
 *
 * @module
 */
import type * as Aggregate from "@alchemy.run/domain/Aggregate";
import type * as Event from "@alchemy.run/domain/Event";
import * as DomainProjection from "@alchemy.run/domain/Projection";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import * as Context from "effect/Context";
import * as Data from "effect/Data";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import { SqlClient } from "effect/sql/SqlClient";
import { type NamedClass, type NamedProperty, termOf } from "./Expression.ts";
import { type FactsProjection, saidBy } from "./Facts.ts";
import { dialectOf, type Executor, executorOf, make, NotCompilable, setupFor } from "./Sql.ts";
import {
  columnType,
  compile,
  type Compiled,
  type Dialect,
  quoted,
  render,
  sqlName,
  type Table,
  typeOfSchema,
  type ValueType,
} from "./SqlCompile.ts";
import { type Change, StoreError } from "./Store.ts";
import type { Ontology, StoreKey, Terms } from "./Vocabulary.ts";

/**
 * One statement about one individual, as a row of the lake's table.
 *
 * `assert` gives a property a value; `retract` takes a value back, or every
 * value when it names none. `declare` and `undeclare` say an individual is,
 * or is no longer, of a named class. The value is in the one column of its
 * type; the others are null.
 *
 * `event` is an event of the model as it was recorded: `term` is its tag,
 * and `text` its fields as JSON.
 */
export const Row = Schema.Struct({
  /** The property, or the class, the row is about. */
  term: Schema.String,
  /** The individual, as text. */
  subject: Schema.String,
  op: Schema.Literals(["assert", "retract", "declare", "undeclare", "event"]),
  text: Schema.NullOr(Schema.String),
  integer: Schema.NullOr(Schema.Int),
  decimal: Schema.NullOr(Schema.Number),
  boolean: Schema.NullOr(Schema.Boolean),
  /**
   * The row's place among the rows of its term and subject: a later row
   * has a greater one. The same row written twice has the same one.
   */
  seq: Schema.Int,
  /** When it was said, in milliseconds since the epoch. */
  at: Schema.Int,
});
export type Row = typeof Row.Type;

/** How a lake is laid out. */
export interface Options {
  /**
   * The name of the table of statements.
   * @default "facts"
   */
  readonly table?: string;
  /**
   * The table as the engine that reads the lake names it, when that is
   * more than its name: a table of another catalog or schema, written as
   * the engine's SQL writes it. The table is then taken to exist.
   *
   * **Example:** An S3 table, as Athena names it
   * ```typescript
   * { from: `"s3tablescatalog/lake"."bank"."facts"` }
   * ```
   */
  readonly from?: string;
  /**
   * The events the lake also keeps as they were recorded, from
   * `Lake.Events`: each kind of event is then a view of its own, with a
   * column per field.
   */
  readonly events?: ReadonlyArray<{ readonly events: ReadonlyArray<Event.Any> }>;
}

const text = (value: string) => `'${value.replaceAll("'", "''")}'`;

const subjectOf = (individual: unknown): string =>
  typeof individual === "string"
    ? individual
    : typeof individual === "number" || typeof individual === "bigint"
      ? String(individual)
      : (JSON.stringify(individual) ?? "null");

/** The column a value of a type is kept in. */
const columnOf = (type: ValueType): "text" | "integer" | "decimal" | "boolean" =>
  type === "integer" || type === "decimal" || type === "boolean" ? type : "text";

const valueOf = (
  value: unknown,
  type: ValueType,
): Pick<Row, "text" | "integer" | "decimal" | "boolean"> => {
  const none = { text: null, integer: null, decimal: null, boolean: null };
  if (value === undefined) return none;
  switch (type) {
    case "integer":
    case "decimal":
      return { ...none, [type]: Number(value) };
    case "boolean":
      return { ...none, boolean: Boolean(value) };
    case "string":
      return {
        ...none,
        text: typeof value === "string" ? value : (JSON.stringify(value) ?? "null"),
      };
    case "json":
      return { ...none, text: JSON.stringify(value) ?? "null" };
  }
};

/** Where a row falls among the others. */
export interface Order {
  readonly seq: number;
  readonly at: number;
}

/**
 * An ontology laid out for a lake: the rows its statements are written as,
 * and the statements that make its table and views.
 */
export interface Layout {
  readonly table: string;
  /** What makes the layout unusable. */
  readonly problems: ReadonlyArray<string>;
  /** The row that gives a property a value, or with no value takes its values back. */
  readonly stated: (
    property: NamedProperty<string, any, any>,
    subject: unknown,
    value: unknown,
    order: Order,
  ) => Row;
  /** The row that takes one value of a property back. */
  readonly retracted: (
    property: NamedProperty<string, any, any>,
    subject: unknown,
    value: unknown,
    order: Order,
  ) => Row;
  /** The row that says an individual is, or is no longer, of a named class. */
  readonly declared: (
    cls: NamedClass<string, any>,
    individual: unknown,
    said: boolean,
    order: Order,
  ) => Row;
  /** The statement that makes the table, and the one that indexes it. */
  readonly createTable: ReadonlyArray<string>;
  /** The statements that make the views again, in the order to run them. */
  readonly createViews: ReadonlyArray<string>;
  /** Each view's name and the query it is, in the order to make them. */
  readonly views: ReadonlyArray<{ readonly name: string; readonly select: string }>;
  /** The table of statements, as the engine's SQL names it. */
  readonly facts: string;
}

const layoutOf = (compiled: Compiled, options: Options): Layout => {
  const { ontology, dialect } = compiled;
  const table = options.table ?? "facts";
  const facts = options.from ?? quoted(table);
  const problems = [...compiled.problems];
  if (dialect === "spanner") {
    // A lake's views read views, which pass the joins Spanner allows one query.
    problems.push(
      "a lake's views, which Spanner cannot answer: keep it in tables, with SpannerStore",
    );
  }
  for (const taken of [...compiled.tables, ...compiled.views]) {
    if (taken.name === table) {
      problems.push(`a term and the table of statements would both be ${table}`);
    }
  }

  const types = {
    integer: columnType("integer", dialect),
    decimal: columnType("decimal", dialect),
    boolean: columnType("boolean", dialect),
    text: columnType("string", dialect),
  };
  // What a value is cast to, which MySQL names apart from a column's type.
  const casts: Record<ValueType, string> =
    dialect === "mysql"
      ? { integer: "SIGNED", decimal: "DOUBLE", boolean: "SIGNED", string: "CHAR", json: "CHAR" }
      : dialect === "spanner"
        ? {
            integer: "INT64",
            decimal: "FLOAT64",
            boolean: "BOOL",
            string: "STRING",
            json: "STRING",
          }
        : {
            integer: types.integer,
            decimal: types.decimal,
            boolean: types.boolean,
            string: types.text,
            json: types.text,
          };

  /** A row's subject, as the kind's id. */
  const subject = (alias: string, id: ValueType) =>
    id === "integer" || id === "decimal"
      ? `CAST(${alias}."subject" AS ${casts[id]})`
      : `${alias}."subject"`;
  /** A row's value, as the property's range. */
  const value = (alias: string, type: ValueType) => `${alias}.${quoted(columnOf(type))}`;

  /**
   * A property's pairs as they stand: each value given and not since taken
   * back, nor, for a functional property, since replaced.
   */
  const current = (property: NamedProperty<string, any, any>, id: ValueType, type: ValueType) => {
    const term = text(property.name);
    const column = quoted(columnOf(type));
    const replaced = property.characteristics.includes("Functional") ? ` OR b."op" = 'assert'` : "";
    return (
      `SELECT DISTINCT ${subject("a", id)} AS subject, ${value("a", type)} AS value FROM ${facts} a ` +
      `WHERE a."term" = ${term} AND a."op" = 'assert' AND NOT EXISTS (` +
      `SELECT 1 FROM ${facts} b WHERE b."term" = ${term} AND b."subject" = a."subject" AND b."seq" > a."seq" ` +
      `AND ((b."op" = 'retract' AND (b.${column} IS NULL OR b.${column} = a.${column}))${replaced}))`
    );
  };

  /** The individuals said to be of a class, and not since said not to be. */
  const said = (cls: string, id: ValueType) => {
    const term = text(cls);
    return (
      `SELECT DISTINCT ${subject("a", id)} AS id FROM ${facts} a ` +
      `WHERE a."term" = ${term} AND a."op" = 'declare' AND NOT EXISTS (` +
      `SELECT 1 FROM ${facts} b WHERE b."term" = ${term} AND b."subject" = a."subject" ` +
      `AND b."seq" > a."seq" AND b."op" = 'undeclare')`
    );
  };

  // What each table of the SQL layout holds, by its name.
  const columnsOf = new Map<
    string,
    Array<{ property: NamedProperty; column: string; type: ValueType }>
  >();
  const pairsOf = new Map<
    string,
    { property: NamedProperty; subject: ValueType; value: ValueType }
  >();
  const classOf = new Map<string, { name: string; id: ValueType }>();
  for (const property of ontology.properties.values()) {
    const storage = compiled.storageOf(property);
    if (storage._tag === "Column") {
      const columns = columnsOf.get(storage.table) ?? [];
      columns.push({ property, column: storage.column.name, type: storage.column.type });
      columnsOf.set(storage.table, columns);
    } else {
      pairsOf.set(storage.table.table, {
        property,
        subject: storage.table.subject,
        value: storage.table.value,
      });
    }
  }
  for (const cls of ontology.classes.values()) {
    const where = compiled.declaredIn(cls);
    if (where !== undefined) classOf.set(where.table, { name: cls.name, id: where.id });
  }

  const viewOf = (laid: Table): string => {
    const pairs = pairsOf.get(laid.name);
    if (pairs !== undefined) return current(pairs.property, pairs.subject, pairs.value);
    const cls = classOf.get(laid.name);
    const id = laid.key[0]!.type;
    const isKind = laid.columns.some((column) => column.name === "_declared");
    if (!isKind) {
      // A view's column needs a type, which a bare NULL does not have everywhere.
      return cls === undefined
        ? dialect === "spanner"
          ? `SELECT n.id AS id FROM (SELECT CAST(NULL AS ${casts[id]}) AS id) n WHERE 1 = 0`
          : `SELECT CAST(NULL AS ${casts[id]}) AS id WHERE 1 = 0`
        : said(cls.name, id);
    }
    const columns = columnsOf.get(laid.name) ?? [];
    const terms = [...columns.map(({ property }) => property.name), ...(cls ? [cls.name] : [])];
    const selected = [`s.id AS "id"`];
    const joins: Array<string> = [];
    if (cls === undefined) {
      selected.push(`0 AS "_declared"`);
    } else {
      selected.push(`CASE WHEN d.id IS NULL THEN 0 ELSE 1 END AS "_declared"`);
      joins.push(`LEFT JOIN (${said(cls.name, id)}) d ON d.id = s.id`);
    }
    columns.forEach(({ property, column, type }, index) => {
      selected.push(`c${index}.value AS ${quoted(column)}`);
      joins.push(
        `LEFT JOIN (${current(property, id, type)}) c${index} ON c${index}.subject = s.id`,
      );
    });
    return (
      `SELECT ${selected.join(", ")} FROM (SELECT DISTINCT ${subject("a", id)} AS id FROM ${facts} a ` +
      `WHERE a."term" IN (${terms.map(text).join(", ") || "NULL"})) s ${joins.join(" ")}`
    );
  };

  /** One field of an event's JSON, as a column of its type. */
  const field = (name: string, type: ValueType): string => {
    const key = name.replaceAll("'", "''");
    const json = `a."text"`;
    const cast = (scalar: string) =>
      type === "string" || type === "json" ? scalar : `CAST(${scalar} AS ${types[type]})`;
    switch (dialect) {
      case "mysql": {
        const found = `JSON_EXTRACT(${json}, '$."${key.replaceAll('"', '\\"')}"')`;
        return type === "json"
          ? `CAST(${found} AS CHAR)`
          : type === "boolean"
            ? `CASE JSON_UNQUOTE(${found}) WHEN 'true' THEN TRUE WHEN 'false' THEN FALSE END`
            : type === "string"
              ? `JSON_UNQUOTE(${found})`
              : `CAST(JSON_UNQUOTE(${found}) AS ${casts[type]})`;
      }
      case "sqlite":
        return `json_extract(${json}, '$.${key}')`;
      case "postgres":
        return type === "json"
          ? `CAST(CAST(${json} AS json) -> '${key}' AS TEXT)`
          : cast(`CAST(${json} AS json) ->> '${key}'`);
      case "trino":
        return type === "json"
          ? `json_format(json_extract(${json}, '$.${key}'))`
          : cast(`json_extract_scalar(${json}, '$.${key}')`);
      case "clickhouse":
        return type === "json"
          ? `JSONExtractRaw(${json}, '${key}')`
          : `JSONExtract(${json}, '${key}', 'Nullable(${types[type === "string" ? "text" : type]})')`;
      case "bigquery":
        return type === "json"
          ? `JSON_QUERY(${json}, '$.${key}')`
          : cast(`JSON_VALUE(${json}, '$.${key}')`);
      case "spanner":
        // Spanner reads a path only of a JSON value, which the text is parsed to.
        return type === "json"
          ? `TO_JSON_STRING(JSON_QUERY(PARSE_JSON(${json}), '$.${key}'))`
          : cast(`JSON_VALUE(PARSE_JSON(${json}), '$.${key}')`);
      case "snowflake":
        return type === "json"
          ? `TO_JSON(GET(PARSE_JSON(${json}), '${key}'))`
          : `CAST(GET(PARSE_JSON(${json}), '${key}') AS ${types[type === "string" ? "text" : type]})`;
      case "redshift":
        // A field that is not there is an empty text, which is no number.
        return type === "json" || type === "string"
          ? `json_extract_path_text(${json}, '${key}')`
          : type === "boolean"
            ? // Redshift casts no text to a boolean.
              `CASE json_extract_path_text(${json}, '${key}') WHEN 'true' THEN TRUE WHEN 'false' THEN FALSE END`
            : cast(`NULLIF(json_extract_path_text(${json}, '${key}'), '')`);
    }
  };

  const recorded = new Map<string, Event.Any>();
  for (const projection of options.events ?? []) {
    for (const event of projection.events) recorded.set(event.tag, event);
  }
  const eventViews = [...recorded.values()].map((event) => {
    const fields = Object.entries(
      (event as unknown as { readonly fields: Record<string, Schema.Top> }).fields,
    ).filter(([name]) => name !== "_tag");
    for (const [name] of fields) {
      if (name === "subject" || name === "seq" || name === "at") {
        problems.push(`the event ${event.tag} has a field ${name}, which its view's own column is`);
      }
    }
    return {
      name: sqlName(event.tag),
      select:
        `SELECT DISTINCT a."subject" AS "subject", a."seq" AS "seq", a."at" AS "at"` +
        fields
          .map(
            ([name, schema]) =>
              `, ${field(name, typeOfSchema(schema))} AS ${quoted(sqlName(name))}`,
          )
          .join("") +
        ` FROM ${facts} a WHERE a."term" = ${text(event.tag)} AND a."op" = 'event'`,
    };
  });
  for (const view of eventViews) {
    if ([...compiled.tables, ...compiled.views].some((taken) => taken.name === view.name)) {
      problems.push(`a term and an event would both be the view ${view.name}`);
    }
  }

  const views = [
    ...compiled.tables.map((laid) => ({ name: laid.name, select: viewOf(laid) })),
    ...compiled.views.map((view) => ({ name: view.name, select: view.select })),
    ...eventViews,
  ];
  const cascade = dialect === "postgres" ? " CASCADE" : "";

  const row = (term: string, individual: unknown, op: Row["op"], order: Order): Row => ({
    term,
    subject: subjectOf(individual),
    op,
    text: null,
    integer: null,
    decimal: null,
    boolean: null,
    seq: order.seq,
    at: order.at,
  });
  const typeOfValue = (property: NamedProperty<string, any, any>): ValueType => {
    const storage = compiled.storageOf(property);
    return storage._tag === "Column" ? storage.column.type : storage.table.value;
  };

  return {
    table,
    problems,
    stated: (property, individual, given, order) => ({
      ...row(property.name, individual, given === undefined ? "retract" : "assert", order),
      ...valueOf(given, typeOfValue(property)),
    }),
    retracted: (property, individual, given, order) => ({
      ...row(property.name, individual, "retract", order),
      ...valueOf(given, typeOfValue(property)),
    }),
    declared: (cls, individual, isSaid, order) =>
      row(cls.name, individual, isSaid ? "declare" : "undeclare", order),
    createTable:
      options.from !== undefined
        ? []
        : dialect === "postgres" || dialect === "sqlite"
          ? [
              `CREATE TABLE IF NOT EXISTS ${facts} ("term" TEXT NOT NULL, "subject" TEXT NOT NULL, "op" TEXT NOT NULL, ` +
                `"text" TEXT, "integer" ${types.integer}, "decimal" ${types.decimal}, "boolean" ${types.boolean}, ` +
                `"seq" ${types.integer} NOT NULL, "at" ${types.integer} NOT NULL)`,
              `CREATE INDEX IF NOT EXISTS ${quoted(`${table}_term_subject`)} ON ${facts} ("term", "subject", "seq")`,
            ]
          : dialect === "spanner"
            ? [
                // Every table of Spanner has a key, and a row of the lake has none of its own.
                `CREATE TABLE IF NOT EXISTS ${facts} ("id" STRING(36) DEFAULT (GENERATE_UUID()), ` +
                  `"term" ${types.text} NOT NULL, "subject" ${types.text} NOT NULL, "op" ${types.text} NOT NULL, ` +
                  `"text" ${types.text}, "integer" ${types.integer}, "decimal" ${types.decimal}, "boolean" ${types.boolean}, ` +
                  `"seq" ${types.integer} NOT NULL, "at" ${types.integer} NOT NULL) PRIMARY KEY ("id")`,
              ]
            : dialect === "mysql"
              ? [
                  `CREATE TABLE IF NOT EXISTS ${facts} ("term" ${columnType("string", dialect, true)} NOT NULL, ` +
                    `"subject" ${columnType("string", dialect, true)} NOT NULL, "op" ${columnType("string", dialect, true)} NOT NULL, ` +
                    `"text" ${types.text}, "integer" ${types.integer}, "decimal" ${types.decimal}, "boolean" ${types.boolean}, ` +
                    `"seq" ${types.integer} NOT NULL, "at" ${types.integer} NOT NULL, ` +
                    `INDEX ${quoted(`${table}_term_subject`)} ("term", "subject", "seq"))`,
                ]
              : dialect === "clickhouse"
                ? [
                    // A column of ClickHouse holds no null unless it says so.
                    `CREATE TABLE IF NOT EXISTS ${facts} ("term" ${types.text}, "subject" ${types.text}, "op" ${types.text}, ` +
                      `"text" Nullable(${types.text}), "integer" Nullable(${types.integer}), "decimal" Nullable(${types.decimal}), ` +
                      `"boolean" Nullable(${types.boolean}), "seq" ${types.integer}, "at" ${types.integer}) ` +
                      `ENGINE = MergeTree ORDER BY ("term", "subject", "seq")`,
                  ]
                : [
                    `CREATE TABLE IF NOT EXISTS ${facts} ("term" ${types.text}, "subject" ${types.text}, "op" ${types.text}, ` +
                      `"text" ${types.text}, "integer" ${types.integer}, "decimal" ${types.decimal}, "boolean" ${types.boolean}, ` +
                      `"seq" ${types.integer}, "at" ${types.integer})`,
                  ],
    views,
    createViews:
      dialect === "postgres" || dialect === "sqlite"
        ? [
            // A view may read another: every one goes before any is made again.
            ...views
              .toReversed()
              .map((view) => `DROP VIEW IF EXISTS ${quoted(view.name)}${cascade}`),
            ...views.map((view) => `CREATE VIEW ${quoted(view.name)} AS ${view.select}`),
          ]
        : views.map(
            (view) =>
              // A view of Spanner says whose rights it reads with.
              `CREATE OR REPLACE VIEW ${quoted(view.name)}${dialect === "spanner" ? " SQL SECURITY INVOKER" : ""} AS ${view.select}`,
          ),
    facts,
  };
};

/**
 * An ontology's layout in a lake, for the engine that will read it.
 *
 * **Example:** The rows and the views of the bank
 * ```typescript
 * const lake = Lake.layout(BankOntology, "postgres");
 * lake.stated(Balance, accountId, -20, { seq: 7, at: Date.now() });
 * // { term: "Balance", subject: "a-1", op: "assert", integer: -20, seq: 7, … }
 * lake.createViews;
 * // CREATE VIEW "account" AS SELECT s.id AS "id", …, c0.value AS "balance" FROM …
 * // CREATE VIEW "overdrawn" AS SELECT …
 * ```
 */
export const layout = (ontology: Terms, dialect: Dialect, options: Options = {}): Layout =>
  layoutOf(compile(ontology, dialect), options);

/**
 * The statements that make an ontology's table of statements and the views
 * over it, for a migration file. Every one is safe to run again.
 */
export const ddl = (
  ontology: Terms,
  dialect: Dialect,
  options: Options & {
    /** The BigQuery dataset the table and views are in, as `project.dataset`. */
    readonly schema?: string;
  } = {},
): ReadonlyArray<string> => {
  const made = layout(ontology, dialect, options);
  return [...made.createTable, ...made.createViews].map((statement) =>
    render(statement, dialect, options.schema),
  );
};

/** The rows could not be written to the lake. */
export class WriteError extends Data.TaggedError("Lake.WriteError")<{
  readonly message: string;
  readonly cause?: unknown;
}> {}

/**
 * Where a lake's rows are written: a stream into an Iceberg table, or a
 * table of a database. It may be given the same row more than once.
 */
export class Writer extends Context.Service<
  Writer,
  {
    readonly write: (rows: ReadonlyArray<Row>) => Effect.Effect<void, WriteError, RuntimeContext>;
  }
>()("alchemy/Ontology/Lake/Writer") {}

/**
 * The Layer of a `Facts.Projection` that writes to a lake: each event
 * becomes a row per property it states. It needs a `Lake.Writer`.
 *
 * **Example:** An account's events, as rows of the lake
 * ```typescript
 * export class AccountHistory extends Facts.Projection("AccountHistory", {
 *   from: Account,
 *   properties: [HeldBy, Balance],
 * }) {}
 *
 * export const AccountHistoryLive = Lake.toLayer(AccountHistory, BankOntology);
 * ```
 */
export const toLayer = <
  P extends DomainProjection.Any & {
    readonly sources: FactsProjection["sources"];
    readonly toLayer: (build: never) => unknown;
  },
>(
  projection: P,
  ontology: Terms,
  options: Options & {
    /** How many inputs of one key are written at once, and how long to wait for them. */
    readonly batch?: DomainProjection.Options["batch"];
  } = {},
) =>
  (projection as unknown as FactsProjection).toLayer(
    Effect.gen(function* () {
      const writer = yield* Writer;
      // The rows are the same for every engine: only the views differ.
      const lake = layout(ontology, "postgres", options);
      const sources = projection.sources();
      return Effect.fn(function* (
        batch: ReadonlyArray<{
          readonly key: unknown;
          readonly event: { readonly _tag: string };
          readonly envelope: { readonly at: DateTime.Utc };
          readonly state: unknown;
          readonly position: number;
        }>,
      ) {
        const rows: Array<Row> = [];
        for (const { key, event, envelope, state, position } of batch) {
          // An aggregate key is a ref; a schema key is the value itself.
          const subject =
            typeof key === "object" && key !== null ? (key as { readonly id: unknown }).id : key;
          const order = { seq: position, at: DateTime.toEpochMillis(envelope.at) };
          for (const { property, source } of sources) {
            const said = saidBy(source, event, state);
            if (said === undefined) continue;
            rows.push(
              said._tag === "Retract" && said.value !== undefined
                ? lake.retracted(property, subject, said.value, order)
                : lake.stated(property, subject, said.value, order),
            );
          }
        }
        // The lake is this projection's own: a write it refuses is a defect, and is retried.
        if (rows.length > 0) yield* writer.write(rows).pipe(Effect.orDie);
      }) as never;
    }),
    options.batch ? { batch: options.batch } : {},
  ) as Layer.Layer<DomainProjection.Identifier<P>, never, Writer>;

/** A projection that keeps a model's events in a lake as they were recorded. */
export type EventsProjection<
  Name extends string = string,
  S extends Aggregate.Any = Aggregate.Any,
> = DomainProjection.ProjectionClass<
  Name,
  readonly [S],
  S,
  ReadonlyArray<Event.Any>,
  readonly []
> & {
  /** The kinds of event the projection keeps. */
  readonly events: ReadonlyArray<Event.Any>;
};

/**
 * A projection that keeps an aggregate's events in the lake as they were
 * recorded, beside the facts they state: each event is a row, and each kind
 * of event a view with a column per field. List it in the model's
 * `projections`, provide its Layer with `Lake.eventsToLayer`, and name it in
 * the lake's `events` so its views are made.
 *
 * **Example:** Every event of an account, for whoever analyses them
 * ```typescript
 * export class AccountEvents extends Lake.Events("AccountEvents", { from: Account }) {}
 *
 * export const AccountEventsLive = Lake.eventsToLayer(AccountEvents);
 *
 * export const BankLake = Lake.EngineStore(BankOntology, { events: [AccountEvents] });
 * ```
 *
 * ```sql
 * SELECT subject, amount, balance_after FROM money_moved ORDER BY seq;
 * ```
 */
export const Events = <const Name extends string, S extends Aggregate.Any>(
  name: Name,
  given: {
    /** The aggregate whose events are kept. */
    readonly from: S;
    /**
     * The kinds of event to keep.
     * @default every event of the aggregate
     */
    readonly events?: ReadonlyArray<Event.Any>;
  },
): EventsProjection<Name, S> => {
  const events = given.events ?? given.from.definition.events;
  const projection = DomainProjection.make(name, () => ({
    from: [given.from],
    key: given.from as never,
    on: [...events],
  })) as unknown as EventsProjection<Name, S>;
  return Object.assign(projection, { events });
};

/**
 * The Layer of a `Lake.Events` projection: each event becomes a row of the
 * lake's table. It needs a `Lake.Writer`.
 */
export const eventsToLayer = <
  P extends DomainProjection.Any & {
    readonly events: ReadonlyArray<Event.Any>;
    readonly toLayer: (build: never) => unknown;
  },
>(
  projection: P,
  options: {
    /** How many inputs of one key are written at once, and how long to wait for them. */
    readonly batch?: DomainProjection.Options["batch"];
  } = {},
) =>
  (projection as unknown as EventsProjection).toLayer(
    Effect.gen(function* () {
      const writer = yield* Writer;
      const encoders = new Map(
        projection.events.map((event) => [
          event.tag,
          Schema.encodeUnknownEffect(
            Schema.toCodecJson(event) as unknown as Schema.Codec<unknown, unknown>,
          ),
        ]),
      );
      return Effect.fn(function* (
        batch: ReadonlyArray<{
          readonly key: unknown;
          readonly event: { readonly _tag: string };
          readonly envelope: { readonly at: DateTime.Utc };
          readonly position: number;
        }>,
      ) {
        const rows: Array<Row> = [];
        for (const { key, event, envelope, position } of batch) {
          const encode = encoders.get(event._tag);
          if (encode === undefined) continue;
          const { _tag, ...fields } = (yield* encode(event)) as { readonly _tag: string };
          rows.push({
            term: _tag,
            // An aggregate key is a ref: its id is the subject.
            subject: subjectOf(
              typeof key === "object" && key !== null ? (key as { readonly id: unknown }).id : key,
            ),
            op: "event",
            text: JSON.stringify(fields),
            integer: null,
            decimal: null,
            boolean: null,
            seq: position,
            at: DateTime.toEpochMillis(envelope.at),
          });
        }
        if (rows.length > 0) yield* writer.write(rows);
        // An event the model recorded is one its own schema encodes, and the lake is
        // this projection's own: a write it refuses is a defect, and is retried.
      }, Effect.orDie) as never;
    }),
    options.batch ? { batch: options.batch } : {},
  ) as Layer.Layer<DomainProjection.Identifier<P>, never, Writer>;

/** A row's term, subject, op and value, as SQL writes each. */
const cellsOf = (dialect: Dialect, row: Row): ReadonlyArray<string> => {
  const boolean =
    row.boolean === null
      ? "NULL"
      : dialect === "sqlite"
        ? row.boolean
          ? "1"
          : "0"
        : row.boolean
          ? "TRUE"
          : "FALSE";
  const number = (n: number | null) => (n === null || !Number.isFinite(n) ? "NULL" : String(n));
  return [
    text(row.term),
    text(row.subject),
    text(row.op),
    row.text === null ? "NULL" : text(row.text),
    number(row.integer),
    number(row.decimal),
    boolean,
  ];
};

const columns = `("term", "subject", "op", "text", "integer", "decimal", "boolean", "seq", "at")`;

const insert = (facts: string, dialect: Dialect, row: Row, seq: string, from = "") =>
  `INSERT INTO ${facts} ${columns} SELECT ${cellsOf(dialect, row).join(", ")}, ${seq}, ${row.at}${from}`;

/**
 * The statements that append many rows after every row there is, in the
 * order given: one statement for as many rows as an engine takes in one.
 */
const insertAfter = (facts: string, dialect: Dialect, rows: ReadonlyArray<Row>) => {
  const names = ["term", "subject", "op", "text", "integer", "decimal", "boolean"];
  // A column of nothing but NULL has no type of its own, which these engines ask for.
  // MySQL and SQLite ask for none, and ClickHouse finds the one that holds every row's.
  const types =
    dialect === "mysql" || dialect === "sqlite" || dialect === "clickhouse"
      ? undefined
      : (["string", "string", "string", "string", "integer", "decimal", "boolean"] as const).map(
          (type) => columnType(type, dialect),
        );
  const top = `CROSS JOIN (SELECT COALESCE(MAX("seq"), 0) AS "top" FROM ${facts}) m`;
  const statement = (selects: ReadonlyArray<string>) =>
    dialect === "sqlite"
      ? // SQLite takes few SELECTs in a union, and any number of rows of values, which it numbers.
        `INSERT INTO ${facts} ${columns} ` +
        `SELECT ${names.map((_, index) => `v.column${index + 1}`).join(", ")}, m."top" + v.column8, v.column9 ` +
        `FROM (VALUES ${selects.join(", ")}) v ${top}`
      : `INSERT INTO ${facts} ${columns} ` +
        `SELECT ${names.map((name) => `v.${quoted(name)}`).join(", ")}, m."top" + v."n", v."at" ` +
        `FROM (${selects.join(" UNION ALL ")}) v ${top}`;
  const out: Array<string> = [];
  let selects: Array<string> = [];
  let size = 0;
  for (const row of rows) {
    const cells = cellsOf(dialect, row);
    const first = selects.length === 0;
    const select =
      dialect === "sqlite"
        ? `(${cells.join(", ")}, ${selects.length + 1}, ${row.at})`
        : first
          ? `SELECT ${cells
              .map(
                (cell, index) =>
                  `${types === undefined ? cell : `CAST(${cell} AS ${types[index]})`} AS ${quoted(names[index]!)}`,
              )
              .join(", ")}, 1 AS "n", ${row.at} AS "at"`
          : `SELECT ${cells.join(", ")}, ${selects.length + 1}, ${row.at}`;
    selects.push(select);
    size += select.length;
    // The shortest statement an engine takes is Redshift's, of 100,000 characters.
    if (size > 48_000 || selects.length === 500) {
      out.push(statement(selects));
      selects = [];
      size = 0;
    }
  }
  if (selects.length > 0) out.push(statement(selects));
  return out;
};

/**
 * A `Lake.Writer` that appends to the table of a SQL database: the lake's
 * layout where there is no lake, as in a test. It makes the table if it is
 * missing.
 *
 * @layer
 * @provides Lake.Writer
 */
export const SqlWriter = (options: Options = {}): Layer.Layer<Writer, NotCompilable, SqlClient> =>
  Layer.effect(
    Writer,
    Effect.gen(function* () {
      const sql = yield* SqlClient;
      const dialect = dialectOf(sql);
      if (dialect === undefined) {
        return yield* new NotCompilable({
          message:
            "A lake's table is made for Postgres, MySQL and SQLite, and the SqlClient speaks none of them.",
        });
      }
      const table = options.table ?? "facts";
      const refused = (cause: unknown) =>
        new WriteError({ message: `The database refused a row of ${table}.`, cause });
      // Its shape does not depend on the ontology.
      const { createTable } = layoutOf(
        compile(
          { name: table, classes: new Map(), properties: new Map() } as unknown as Terms,
          dialect,
        ),
        options,
      );
      const setup = yield* setupFor(dialect, executorOf(sql, dialect).run).pipe(
        Effect.flatMap((written) =>
          Effect.forEach(
            createTable,
            (statement) => sql.unsafe(render(written(statement), dialect)),
            {
              discard: true,
            },
          ),
        ),
        Effect.mapError(refused),
        Effect.cached,
      );
      return {
        write: Effect.fn(function* (rows: ReadonlyArray<Row>) {
          yield* setup;
          const facts = options.from ?? quoted(table);
          // As many rows a statement as a database takes in one.
          let values: Array<string> = [];
          let size = 0;
          const flush = () => {
            const text = `INSERT INTO ${facts} ${columns} VALUES ${values.join(", ")}`;
            values = [];
            size = 0;
            return sql.unsafe(render(text, dialect)).pipe(Effect.mapError(refused));
          };
          for (const row of rows) {
            const one = `(${cellsOf(dialect, row).join(", ")}, ${row.seq}, ${row.at})`;
            values.push(one);
            size += one.length;
            if (size > 48_000 || values.length === 500) yield* flush();
          }
          if (values.length > 0) yield* flush();
        }),
      };
    }),
  );

/**
 * An ontology's store over a lake's layout in a SQL database: every write
 * appends a row, and every read is a query over the views. Its reads are
 * how an engine that speaks Postgres, MySQL or SQLite reads a lake; its writes
 * are for one writer at a time, as in a test.
 *
 * **Example:** The bank's statements, kept as they were made
 * ```typescript
 * const BankStore = Lake.Store(BankOntology).pipe(Layer.provide(Sqlite));
 * ```
 *
 * @layer
 * @provides Ontology.Store
 */
export const Store = <Name extends string>(
  ontology: Ontology<Name, any>,
  options: Options & {
    /**
     * Make the table if it is missing, and the views again, on first use.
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
      return yield* over(ontology, dialect, executorOf(sql, dialect), options);
    }),
  );

/** A lake's store over whatever runs its dialect's statements. */
const over = Effect.fn(function* <Name extends string>(
  ontology: Ontology<Name, any>,
  dialect: Dialect,
  executor: Executor,
  options: Options & { readonly setup?: boolean },
) {
  const compiled = compile(ontology, dialect);
  const lake = layoutOf(compiled, options);
  if (lake.problems.length > 0) {
    return yield* new NotCompilable({
      message: `The ontology ${termOf(ontology).name} cannot be laid out in a lake: ${lake.problems.join("; ")}.`,
    });
  }
  // A row written here follows every row there is.
  const next = `COALESCE(MAX("seq"), 0) + 1`;
  const from = ` FROM ${lake.facts}`;
  return yield* make(compiled, executor, options.setup ?? true, {
    setup: [...lake.createTable, ...lake.createViews],
    writes: ({ run }) => {
      const append = (row: Row) => Effect.asVoid(run(insert(lake.facts, dialect, row, next, from)));
      const order = { seq: 0, at: 0 };
      const now = Effect.map(DateTime.now, (at) => ({
        ...order,
        at: DateTime.toEpochMillis(at),
      }));
      const noValue = (property: NamedProperty<string, any, any>) =>
        new StoreError({ message: `${property.name} cannot be given no value.` });
      const computed = (cls: NamedClass<string, any>) =>
        new StoreError({
          message: `${cls.name} is computed from an expression: nothing can be said to be of it.`,
        });
      return {
        apply: Effect.fn(function* (changes: ReadonlyArray<Change>) {
          const at = yield* now;
          const rows: Array<Row> = [];
          for (const change of changes) {
            switch (change._tag) {
              case "Assert":
                if (change.value === undefined) return yield* noValue(change.property);
                rows.push(lake.stated(change.property, change.subject, change.value, at));
                break;
              case "Retract":
                rows.push(lake.retracted(change.property, change.subject, change.value, at));
                break;
              case "Declare":
                if (compiled.declaredIn(change.class) === undefined) {
                  return yield* computed(change.class);
                }
                rows.push(lake.declared(change.class, change.individual, true, at));
                break;
              case "Undeclare":
                rows.push(lake.declared(change.class, change.individual, false, at));
            }
          }
          // Each statement's rows follow the rows of the one before.
          yield* Effect.forEach(insertAfter(lake.facts, dialect, rows), run, { discard: true });
        }),
        assert: (property, subject, value) =>
          value === undefined
            ? property.pipe(noValue, Effect.fail)
            : Effect.flatMap(now, (at) => append(lake.stated(property, subject, value, at))),
        retract: (property, subject, value) =>
          Effect.flatMap(now, (at) => append(lake.retracted(property, subject, value, at))),
        declare: (cls, individual) =>
          compiled.declaredIn(cls) === undefined
            ? cls.pipe(computed, Effect.fail)
            : Effect.flatMap(now, (at) => append(lake.declared(cls, individual, true, at))),
        undeclare: (cls, individual) =>
          Effect.flatMap(now, (at) => append(lake.declared(cls, individual, false, at))),
      };
    },
  });
});

/**
 * The engine that reads a lake: Athena, Trino, or anything else that runs
 * the dialect it names over the lake's table.
 */
export class Engine extends Context.Service<
  Engine,
  {
    /** The SQL the engine speaks. */
    readonly dialect: Dialect;
    /**
     * The lake's table as the engine names it, when the engine was told
     * which it is. It is read on the store's first statement.
     */
    readonly table?: Effect.Effect<string>;
    /**
     * Where the engine keeps the table and views, when a statement must
     * say so: a BigQuery dataset, as `project.dataset`. It is read on the
     * store's first statement.
     */
    readonly schema?: Effect.Effect<string>;
    /**
     * Make the lake's table and views, given every statement at once, when
     * the engine changes its schema apart from its queries.
     * @default each statement is run with `query`
     */
    readonly setup?: (statements: ReadonlyArray<string>) => Effect.Effect<void, StoreError>;
    /** Run one statement and give back its rows, each by column name. */
    readonly query: (
      sql: string,
    ) => Effect.Effect<ReadonlyArray<Readonly<Record<string, unknown>>>, StoreError>;
  }
>()("alchemy/Ontology/Lake/Engine") {}

/**
 * An ontology's store over a lake, read by the lake's own engine: every
 * read is a query the engine runs over the views. It is how a program asks
 * the lake what an agent or a dashboard asks it in SQL.
 *
 * Its writes append a row through the engine, one writer at a time: a lake
 * is written by its projections (`Lake.toLayer`), and these are for a test
 * or a correction made by hand.
 *
 * **Example:** Ask Athena for the overdrawn accounts
 * ```typescript
 * const BankLake = Lake.EngineStore(BankOntology, {
 *   from: `"s3tablescatalog/lake"."bank"."facts"`,
 * }).pipe(Layer.provide(OntologyAWS.Athena(workGroup, results)));
 * ```
 *
 * @layer
 * @provides Ontology.Store
 */
export const EngineStore = <Name extends string>(
  ontology: Ontology<Name, any>,
  options: Omit<Options, "from"> & {
    /**
     * The table as the engine names it, when that is more than its name.
     * @default the engine's own `table`, when it has one
     */
    readonly from?: string;
    /**
     * Make the table if it is missing, and the views again, on first use.
     * @default true
     */
    readonly setup?: boolean;
  } = {},
): Layer.Layer<StoreKey<Name>, NotCompilable, Engine> =>
  Layer.effect(
    ontology.Store,
    Effect.gen(function* () {
      const engine = yield* Engine;
      const from = options.from ?? engine.table;
      const schema = yield* Effect.cached(engine.schema ?? Effect.succeed(undefined));
      const written = (text: string) =>
        Effect.map(schema, (within) => render(text, engine.dialect, within));
      if (from === undefined || typeof from === "string") {
        return yield* over(
          ontology,
          engine.dialect,
          // An engine that reads a lake has no transactions: a lake's writes need none.
          {
            run: (text) => Effect.flatMap(written(text), engine.query),
            transaction: (effect) => effect,
            setup:
              engine.setup &&
              ((texts) => Effect.flatMap(Effect.forEach(texts, written), engine.setup!)),
          },
          { ...options, from },
        );
      }
      // The statements are written with a mark where the table's name goes.
      const named = yield* Effect.cached(from);
      return yield* over(
        ontology,
        engine.dialect,
        {
          run: (text) =>
            Effect.flatMap(Effect.all([named, written(text)]), ([name, statement]) =>
              engine.query(statement.replaceAll(marked, name)),
            ),
          transaction: (effect) => effect,
          setup:
            engine.setup &&
            ((texts) =>
              Effect.flatMap(Effect.all([named, Effect.forEach(texts, written)]), ([name, all]) =>
                engine.setup!(all.map((statement) => statement.replaceAll(marked, name))),
              )),
        },
        { ...options, from: unnamed },
      );
    }),
  );

/** Where a table's name goes in a statement written before the name is known. */
const unnamed = `"\u0000lake\u0000"`;
/** The mark, as any dialect's rendering leaves it. */
const marked = /["`]\u0000lake\u0000["`]/g;

/**
 * An ontology as SQL: its kinds of thing as tables, its properties as
 * columns and pair tables, and its expressions as queries over them.
 *
 * The queries give the answers `Ontology.evaluate` gives over the same
 * facts, with two limits. A property defined through itself by way of
 * another (an inverse of an inverse, a chain that leads back) contributes
 * its stated pairs only where it is met again. And a schema check SQL has
 * no words for is reported, never guessed at.
 *
 * @module
 */
import type * as Schema from "effect/Schema";
import { dataRangeOf } from "./Datatype.ts";
import { kindsOf } from "./Evaluate.ts";
import {
  type ClassExpression,
  domainOf,
  type NamedClass,
  type NamedProperty,
  type PropertyExpression,
  rangeOf,
} from "./Expression.ts";
import type { Terms } from "./Vocabulary.ts";

/**
 * The SQL dialects an ontology compiles to. `postgres`, `mysql` and `sqlite`
 * keep tables that are updated in place. The rest read a table that is only
 * appended to: `trino` is what Athena, Trino and Presto speak, and
 * `clickhouse`, `bigquery`, `redshift` and `snowflake` are those
 * warehouses' own. `spanner` is Cloud Spanner's GoogleSQL.
 */
export type Dialect =
  | "postgres"
  | "mysql"
  | "sqlite"
  | "trino"
  | "clickhouse"
  | "bigquery"
  | "redshift"
  | "snowflake"
  | "spanner";

/** How a value is kept in a column. `json` is any other value, as JSON text. */
export type ValueType = "integer" | "decimal" | "string" | "boolean" | "json";

/** One column of a table. */
export interface Column {
  readonly name: string;
  readonly type: ValueType;
}

/** One table of an ontology's layout. */
export interface Table {
  readonly name: string;
  /** The columns that make its primary key. */
  readonly key: ReadonlyArray<Column>;
  /** Its other columns. Every one may be null, but `_declared`. */
  readonly columns: ReadonlyArray<Column>;
  /** The columns worth an index: the ones a query looks rows up by. */
  readonly indexed: ReadonlyArray<string>;
}

/** Where a kind of thing is kept: a row per individual, a column per functional property. */
interface KindTable {
  readonly table: string;
  readonly id: ValueType;
  /** The column of each functional property kept on the row, by the property's name. */
  readonly columns: Map<string, Column>;
}

/** Where a property with several values is kept: a row per pair. */
interface PairTable {
  readonly table: string;
  readonly subject: ValueType;
  readonly value: ValueType;
}

/** Where the individuals said to be of a class with no table of its own are kept. */
interface DeclaredTable {
  readonly table: string;
  readonly id: ValueType;
}

/** A query, and what in it SQL could not state. A query with problems must not be run. */
export interface Query {
  readonly sql: string;
  readonly problems: ReadonlyArray<string>;
}

/**
 * The values of a statement that are sent beside its text, not in it. The
 * text of a read is then the same whoever it is asked about, so a database
 * that keeps the plans of the statements it has seen plans it once.
 */
export interface Slots {
  readonly values: Array<{
    /** The value as text, or for `array` as a Postgres array of texts. */
    readonly value: string;
    readonly type: ValueType;
    /** The value as it is written into a statement's text. */
    readonly written: string;
    /** Whether the value is many values of the type, sent as one. */
    readonly array?: boolean;
  }>;
  /** The slot of a value already kept, by its literal. */
  readonly known: Map<string, number>;
}

/** No values kept yet. */
export const slots = (): Slots => ({ values: [], known: new Map() });

// A character no statement is written with, around a slot's number.
const mark = "\u0001";
const marked = /\u0001(\d+)\u0001/g;

/**
 * Many values kept as one: a Postgres array, so a statement's text is the
 * same however many it is given. Each is the mark of a value already kept.
 */
export const arrayOf = (kept: Slots, type: ValueType, marks: ReadonlyArray<string>): string => {
  const elements = marks.map((one) => {
    const { value } = kept.values[Number(one.slice(1, -1))]!;
    return `"${value.replaceAll("\\", "\\\\").replaceAll('"', '\\"')}"`;
  });
  kept.values.push({ type, value: `{${elements.join(",")}}`, written: "", array: true });
  return `${mark}${kept.values.length - 1}${mark}`;
};

/** A statement with each marked value written into its text. */
export const inline = (sql: string, kept: Slots): string =>
  sql.replaceAll(marked, (_, digits: string) => kept.values[Number(digits)]!.written);

/**
 * A statement with a parameter where each value was marked, and the values
 * in the order of the parameters. Every value is sent as text and cast to
 * its column's type, so none depends on how a driver writes it.
 */
export const bind = (
  sql: string,
  kept: Slots,
  dialect: Dialect,
): { readonly text: string; readonly params: ReadonlyArray<string> } => {
  const params: Array<string> = [];
  const numbers = new Map<number, number>();
  const text = sql.replaceAll(marked, (_, digits: string) => {
    const slot = Number(digits);
    const { value, type, array } = kept.values[slot]!;
    if (dialect === "mysql") {
      // MySQL's parameters have no numbers: a value used twice is sent twice.
      params.push(value);
      return type === "integer" || type === "boolean"
        ? "CAST(? AS SIGNED)"
        : type === "decimal"
          ? "CAST(? AS DOUBLE)"
          : "?";
    }
    let number = numbers.get(slot);
    if (number === undefined) {
      params.push(value);
      numbers.set(slot, (number = params.length));
    }
    return dialect === "sqlite"
      ? `CAST(?${number} AS ${columnType(type, dialect)})`
      : `CAST($${number} AS ${columnType(type, dialect)}${array === true ? "[]" : ""})`;
  });
  return { text, params };
};

/** A view of a class that is computed from an expression. */
export interface View {
  readonly name: string;
  /** The class it lists. */
  readonly term: string;
  /** A `SELECT` of one column, `id`. */
  readonly select: string;
}

/** An ontology compiled for one dialect. */
export interface Compiled {
  readonly ontology: Terms;
  readonly dialect: Dialect;
  readonly tables: ReadonlyArray<Table>;
  readonly views: ReadonlyArray<View>;
  /** The classes that have no view, and why. */
  readonly withoutView: ReadonlyArray<{ readonly term: string; readonly reason: string }>;
  /** What makes the layout unusable: two terms that would share a table's name. */
  readonly problems: ReadonlyArray<string>;
  /** How a named property is kept. */
  readonly storageOf: (property: NamedProperty<string, any, any>) =>
    | {
        readonly _tag: "Column";
        readonly table: string;
        readonly column: Column;
        readonly id: ValueType;
      }
    | { readonly _tag: "Pairs"; readonly table: PairTable };
  /** How the individuals said to be of a named class are kept. `undefined` for a computed class. */
  readonly declaredIn: (
    cls: NamedClass<string, any>,
  ) =>
    | { readonly _tag: "Kind"; readonly table: string; readonly id: ValueType }
    | { readonly _tag: "Declared"; readonly table: string; readonly id: ValueType }
    | undefined;
  /**
   * A value as a literal of a column type. Given `slots`, here and in the
   * queries below, a value is kept there and marked in the text: `bind`
   * then writes the statement with a parameter for each.
   */
  readonly literal: (value: unknown, type: ValueType, slots?: Slots) => Query;
  /** The individuals of a class, as rows of one column, `id`. `undefined` when they cannot be listed. */
  readonly members: (expression: ClassExpression, slots?: Slots) => Query | undefined;
  /** Whether an individual is of a class, as one row of one column, `ok` (1 or 0). */
  readonly has: (expression: ClassExpression, individual: unknown, slots?: Slots) => Query;
  /** Whether an individual is of each of several classes, as one row of a column a class: `ok0`, `ok1`, … */
  readonly hasEach: (
    expressions: ReadonlyArray<ClassExpression>,
    individual: unknown,
    slots?: Slots,
  ) => Query;
  /** A property's pairs, as rows of `subject` and `value`. */
  readonly pairs: (property: PropertyExpression, slots?: Slots) => Query;
  /** A condition on a SQL expression that holds when it is of the class. */
  readonly condition: (expression: ClassExpression, of: string) => Query;
  /** How the individuals of a class, a property's subjects and its values are kept. */
  readonly typeOf: (expression: ClassExpression) => ValueType;
}

/** A term's name as a SQL name: `HeldBy` is `held_by`. */
export const sqlName = (name: string): string =>
  name
    .replace(/([a-z0-9])([A-Z])/g, "$1_$2")
    .replace(/[^A-Za-z0-9]+/g, "_")
    .toLowerCase();

/** A SQL name, quoted. */
export const quoted = (name: string): string => `"${name.replaceAll('"', '""')}"`;

/** Whether a dialect follows a property to a fixpoint (`WITH RECURSIVE`). */
const recurses = (dialect: Dialect): boolean =>
  dialect === "postgres" || dialect === "sqlite" || dialect === "mysql";

/** A dialect's name, as its engine is called. */
const nameOf: Record<Dialect, string> = {
  postgres: "Postgres",
  mysql: "MySQL",
  sqlite: "SQLite",
  trino: "Trino",
  clickhouse: "ClickHouse",
  bigquery: "BigQuery",
  redshift: "Redshift",
  snowflake: "Snowflake",
  spanner: "Spanner",
};

/**
 * The SQL type of a column, per dialect. `keyed` is a column of a key or an
 * index, which MySQL makes only of a text with a longest length.
 */
export const columnType = (type: ValueType, dialect: Dialect, keyed = false): string => {
  switch (dialect) {
    case "mysql":
      // MySQL compares text without regard to case unless told to compare its bytes.
      return type === "integer"
        ? "BIGINT"
        : type === "decimal"
          ? "DOUBLE"
          : type === "boolean"
            ? "BOOLEAN"
            : `${keyed ? "VARCHAR(255)" : "LONGTEXT"} CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_bin`;
    case "sqlite":
      return type === "integer" || type === "boolean"
        ? "INTEGER"
        : type === "decimal"
          ? "REAL"
          : "TEXT";
    case "postgres":
      return type === "integer"
        ? "BIGINT"
        : type === "decimal"
          ? "DOUBLE PRECISION"
          : type === "boolean"
            ? "BOOLEAN"
            : "TEXT";
    case "trino":
      return type === "integer"
        ? "BIGINT"
        : type === "decimal"
          ? "DOUBLE"
          : type === "boolean"
            ? "BOOLEAN"
            : "VARCHAR";
    case "clickhouse":
      return type === "integer"
        ? "Int64"
        : type === "decimal"
          ? "Float64"
          : type === "boolean"
            ? "Bool"
            : "String";
    case "bigquery":
      return type === "integer"
        ? "INT64"
        : type === "decimal"
          ? "FLOAT64"
          : type === "boolean"
            ? "BOOL"
            : "STRING";
    case "spanner":
      return type === "integer"
        ? "INT64"
        : type === "decimal"
          ? "FLOAT64"
          : type === "boolean"
            ? "BOOL"
            : "STRING(MAX)";
    case "snowflake":
      return type === "integer"
        ? "BIGINT"
        : type === "decimal"
          ? "DOUBLE"
          : type === "boolean"
            ? "BOOLEAN"
            : "VARCHAR";
    case "redshift":
      // Redshift's TEXT is 256 characters: the longest text it keeps is asked for.
      return type === "integer"
        ? "BIGINT"
        : type === "decimal"
          ? "DOUBLE PRECISION"
          : type === "boolean"
            ? "BOOLEAN"
            : "VARCHAR(65535)";
  }
};

/**
 * A statement as a dialect writes it. The compiler quotes every name with
 * double quotes; BigQuery, Spanner and MySQL read those as text, and quote
 * names with backticks. `schema` is the dataset a BigQuery table or view is in.
 */
export const render = (sql: string, dialect: Dialect, schema?: string): string => {
  if (dialect !== "bigquery" && dialect !== "spanner" && dialect !== "mysql") return sql;
  // BigQuery and Spanner speak GoogleSQL.
  const big = dialect !== "mysql";
  // A BigQuery view names the dataset of every table and view it reads.
  const within = schema === undefined ? undefined : `\`${schema.replaceAll("`", "")}\`.`;
  let out = "";
  let code = "";
  // BigQuery has no bare UNION: the kind that drops repeats is named.
  const flush = () => {
    const united = big
      ? code.replaceAll(/\bUNION\b(?!\s+(?:ALL|DISTINCT)\b)/g, "UNION DISTINCT")
      : code;
    out +=
      within === undefined
        ? united
        : united.replaceAll(
            /\b(FROM|JOIN|INTO|VIEW(?: IF EXISTS)?|TABLE(?: IF (?:NOT )?EXISTS)?) (`[^`]+`)(?!\.)/g,
            (_, keyword: string, name: string) => `${keyword} ${within}${name}`,
          );
    code = "";
  };
  for (let i = 0; i < sql.length; i++) {
    const c = sql[i]!;
    if (c === "'") {
      // A text literal: '' inside it is a quote.
      const start = i;
      i++;
      while (i < sql.length && (sql[i] !== "'" || sql[i + 1] === "'")) i += sql[i] === "'" ? 2 : 1;
      flush();
      if (!big) {
        // MySQL reads a backslash in a text as an escape.
        out += `'${sql.slice(start + 1, i).replaceAll("\\", "\\\\")}'`;
        continue;
      }
      // BigQuery escapes with a backslash, and takes no doubled quote or bare line break.
      out += `'${sql
        .slice(start + 1, i)
        .replaceAll("''", "'")
        .replaceAll("\\", "\\\\")
        .replaceAll("'", "\\'")
        .replaceAll("\n", "\\n")
        .replaceAll("\r", "\\r")}'`;
    } else if (c === '"') {
      const start = i + 1;
      i++;
      while (i < sql.length && (sql[i] !== '"' || sql[i + 1] === '"')) i += sql[i] === '"' ? 2 : 1;
      const name = sql.slice(start, i).replaceAll('""', '"');
      // No name of Spanner starts with an underscore: the store's own column ends with it.
      code += `\`${dialect === "spanner" && name.startsWith("_") ? `${name.slice(1)}_` : name}\``;
    } else {
      code += c;
    }
  }
  flush();
  return out;
};

const never = "1 = 0";
const always = "1 = 1";

/** How a schema's values are kept in a column. */
export const typeOfSchema = (schema: Schema.Top): ValueType => {
  switch (dataRangeOf(schema).datatype) {
    case "xsd:integer":
      return "integer";
    case "xsd:decimal":
      return "decimal";
    case "xsd:string":
      return "string";
    case "xsd:boolean":
      return "boolean";
    case "rdfs:Literal":
      return "json";
  }
};

/**
 * Compile an ontology for a dialect: where its facts are kept, and how each
 * of its expressions is asked of them.
 */
export const compile = (ontology: Terms, dialect: Dialect): Compiled => {
  const classOf = (name: string): NamedClass | undefined => ontology.classes.get(name);
  const isNamed = (name: string) => (expression: ClassExpression | PropertyExpression) =>
    (expression._tag === "Class" || expression._tag === "Property") && expression.name === name;

  const typeOf = (expression: ClassExpression): ValueType => {
    if (expression._tag === "Datatype") return typeOfSchema(expression.schema);
    const kind =
      expression._tag === "Class"
        ? (classOf(expression.name) ?? expression)
        : kindsOf(ontology, expression)[0];
    const id = kind?.id ?? kindsOf(ontology, expression).find((k) => k.id !== undefined)?.id;
    if (id === undefined) return "string";
    const type = typeOfSchema(id);
    return type === "json" ? "string" : type;
  };

  // ------------------------------------------------------------------ layout
  const kinds = new Map<string, KindTable>();
  const pairTables = new Map<string, PairTable>();
  const declared = new Map<string, DeclaredTable>();
  const layoutProblems: Array<string> = [];
  const taken = new Map<string, string>();
  const take = (name: string, term: string): string => {
    const holder = taken.get(name);
    if (holder !== undefined && holder !== term) {
      layoutProblems.push(`${holder} and ${term} would both be the table ${name}`);
    }
    taken.set(name, term);
    return name;
  };

  const isComputed = (cls: NamedClass) => cls.equivalentTo.length > 0;
  const kindOf = (name: string): KindTable | undefined => kinds.get(name);
  const addKind = (cls: NamedClass) => {
    if (kinds.has(cls.name)) return;
    kinds.set(cls.name, {
      table: take(sqlName(cls.name), cls.name),
      id: typeOf(cls),
      columns: new Map(),
    });
  };
  for (const cls of ontology.classes.values()) if (cls.id !== undefined) addKind(cls);
  for (const property of ontology.properties.values()) {
    const domain = property.domain._tag === "Class" ? classOf(property.domain.name) : undefined;
    if (
      property.characteristics.includes("Functional") &&
      domain !== undefined &&
      !isComputed(domain)
    ) {
      addKind(domain);
      const column = sqlName(property.name);
      const kind = kindOf(domain.name)!;
      // `id` and `_declared` are the row's own.
      const name = column === "id" || column === "_declared" ? `${column}_` : column;
      for (const [other, held] of kind.columns) {
        if (held.name === name) {
          layoutProblems.push(
            `${other} and ${property.name} would both be the column ${name} of the table ${kind.table}`,
          );
        }
      }
      kind.columns.set(property.name, { name, type: typeOf(property.range) });
    } else {
      pairTables.set(property.name, {
        table: take(sqlName(property.name), property.name),
        subject: typeOf(property.domain),
        value: typeOf(property.range),
      });
    }
  }
  for (const cls of ontology.classes.values()) {
    if (kinds.has(cls.name) || isComputed(cls)) continue;
    declared.set(cls.name, { table: take(sqlName(cls.name), cls.name), id: typeOf(cls) });
  }

  const tables: Array<Table> = [];
  for (const kind of kinds.values()) {
    const columns = [...kind.columns.values()];
    tables.push({
      name: kind.table,
      key: [{ name: "id", type: kind.id }],
      columns: [{ name: "_declared", type: "integer" }, ...columns],
      indexed: [...kind.columns.entries()]
        .filter(([name]) => rangeOf(ontology.properties.get(name)!)._tag !== "Datatype")
        .map(([, column]) => column.name),
    });
  }
  for (const pairs of pairTables.values()) {
    tables.push({
      name: pairs.table,
      key: [
        { name: "subject", type: pairs.subject },
        { name: "value", type: pairs.value },
      ],
      columns: [],
      indexed: ["value"],
    });
  }
  for (const table of declared.values()) {
    tables.push({
      name: table.table,
      key: [{ name: "id", type: table.id }],
      columns: [],
      indexed: [],
    });
  }

  // ----------------------------------------------------------------- queries
  interface Context {
    readonly problems: Array<string>;
    next: number;
    /** Where a value of the statement is kept, when it is not written into the text. */
    readonly slots?: Slots | undefined;
  }
  const alias = (context: Context, prefix: string) => `${prefix}${context.next++}`;

  const literalOf = (context: Context, value: unknown, type: ValueType): string => {
    const written = writtenOf(context, value, type);
    const kept = context.slots;
    // A value SQL cannot keep is a problem already, and is in no statement that runs.
    if (kept === undefined || written === "NULL") return written;
    const key = `${type}:${written}`;
    let slot = kept.known.get(key);
    if (slot === undefined) {
      kept.values.push({
        type,
        written,
        value:
          type === "json"
            ? (JSON.stringify(value) ?? "null")
            : typeof value === "string"
              ? value
              : typeof value === "boolean"
                ? // SQLite and MySQL keep a boolean as a number.
                  dialect === "postgres"
                  ? String(value)
                  : value
                    ? "1"
                    : "0"
                : typeof value === "number" || typeof value === "bigint"
                  ? String(value)
                  : (JSON.stringify(value) ?? "null"),
      });
      kept.known.set(key, (slot = kept.values.length - 1));
    }
    return `${mark}${slot}${mark}`;
  };

  const writtenOf = (context: Context, value: unknown, type: ValueType): string => {
    const text = (s: string) => {
      if (s.includes("\u0000")) context.problems.push("a string with a NUL character");
      return `'${s.replaceAll("'", "''")}'`;
    };
    if (type === "json") return text(JSON.stringify(value) ?? "null");
    if (typeof value === "boolean") {
      return dialect === "sqlite" ? (value ? "1" : "0") : value ? "TRUE" : "FALSE";
    }
    if (typeof value === "number") {
      if (Number.isFinite(value)) return String(value);
      context.problems.push(`the number ${value}`);
      return "NULL";
    }
    if (typeof value === "bigint") return String(value);
    if (typeof value === "string") return text(value);
    return text(JSON.stringify(value) ?? "null");
  };

  // Spanner reads a view's columns only by the name of what they are of, so
  // there every column is written with its table's alias. The other engines
  // get the statements they always did.
  const strict = dialect === "spanner";
  /** A column of the relation aliased `of`. */
  const col = (of: string, name: string) => (strict ? `${of}.${name}` : name);
  /** A table, aliased where its columns are named by the alias. */
  const from = (table: string, of: string) => (strict ? `${table} ${of}` : table);
  /** No pairs, and no individuals: a relation with no rows. */
  const noPairs = strict
    ? `SELECT n.subject AS subject, n.value AS value FROM (SELECT CAST(NULL AS STRING) AS subject, CAST(NULL AS STRING) AS value) n WHERE ${never}`
    : `SELECT NULL AS subject, NULL AS value WHERE ${never}`;

  /** A named property's stated pairs. */
  const stated = (property: NamedProperty): string => {
    const pairs = pairTables.get(property.name);
    if (pairs) {
      return `SELECT ${col("t", "subject")}, ${col("t", "value")} FROM ${from(quoted(pairs.table), "t")}`;
    }
    for (const kind of kinds.values()) {
      const column = kind.columns.get(property.name);
      if (column) {
        const name = col("t", quoted(column.name));
        return `SELECT ${col("t", `"id"`)} AS subject, ${name} AS value FROM ${from(quoted(kind.table), "t")} WHERE ${name} IS NOT NULL`;
      }
    }
    return noPairs;
  };

  const swapped = (context: Context, pairs: string): string => {
    const s = alias(context, "s");
    return `SELECT ${col(s, "value")} AS subject, ${col(s, "subject")} AS value FROM (${pairs}) ${s}`;
  };

  /** A named property's pairs: the stated ones, and what its axioms add. */
  const extension = (context: Context, name: string, busy: ReadonlySet<string>): string => {
    const property = ontology.properties.get(name);
    if (property === undefined) return noPairs;
    if (busy.has(name)) return stated(property);
    const within = new Set(busy).add(name);
    const parts = [stated(property)];
    for (const sub of property.superPropertyOf) parts.push(pairsOf(context, sub, within));
    for (const other of ontology.properties.values()) {
      if (other.name === name) continue;
      if (other.subPropertyOf.some(isNamed(name)))
        parts.push(extension(context, other.name, within));
      if (other.inverseOf.some(isNamed(name))) {
        parts.push(swapped(context, extension(context, other.name, within)));
      }
    }
    for (const other of property.inverseOf) {
      parts.push(swapped(context, pairsOf(context, other, within)));
    }
    const union = (selects: ReadonlyArray<string>) =>
      selects
        .map((select) => {
          const u = alias(context, "u");
          return `SELECT ${col(u, "subject")}, ${col(u, "value")} FROM (${select}) ${u}`;
        })
        .join(" UNION ");
    let pairs = parts.length === 1 ? parts[0]! : union(parts);
    if (property.characteristics.includes("Symmetric")) {
      pairs = union([pairs, swapped(context, pairs)]);
    }
    if (property.characteristics.includes("Transitive") && !recurses(dialect)) {
      // Trino unrolls a recursive query a fixed number of times, and a
      // warehouse takes one only at the top of a statement: neither has a
      // closure to state inside a view.
      context.problems.push(
        `the transitive property ${property.name}, which ${nameOf[dialect]} cannot close`,
      );
    } else if (property.characteristics.includes("Transitive")) {
      const closure = alias(context, "c");
      const step = alias(context, "t");
      pairs =
        `WITH RECURSIVE ${closure}(subject, value) AS (` +
        `SELECT subject, value FROM (${pairs}) ${alias(context, "u")} ` +
        `UNION SELECT ${closure}.subject, ${step}.value FROM ${closure} ` +
        `JOIN (${pairs}) ${step} ON ${closure}.value = ${step}.subject` +
        `) SELECT subject, value FROM ${closure}`;
    }
    return pairs;
  };

  const pairsOf = (
    context: Context,
    expression: PropertyExpression,
    busy: ReadonlySet<string>,
  ): string => {
    switch (expression._tag) {
      case "Property":
        return extension(context, expression.name, busy);
      case "InverseOf":
        return swapped(context, pairsOf(context, expression.property, busy));
      case "PropertyChain":
        return expression.properties
          .map((property) => pairsOf(context, property, busy))
          .reduce((left, right) => {
            const a = alias(context, "a");
            const b = alias(context, "b");
            return `SELECT ${a}.subject AS subject, ${b}.value AS value FROM (${left}) ${a} JOIN (${right}) ${b} ON ${a}.value = ${b}.subject`;
          });
    }
  };

  // MySQL's LENGTH counts bytes.
  const lengthOf = dialect === "mysql" ? "CHAR_LENGTH" : "LENGTH";

  // A schema's own values are part of what a class means: they stay in the text.
  const dataCondition = (context: Context, schema: Schema.Top, of: string): string => {
    const range = dataRangeOf(schema);
    const type = typeOfSchema(schema);
    if (range.oneOf !== undefined) {
      return range.oneOf.length === 0
        ? never
        : `${of} IN (${range.oneOf.map((one) => writtenOf(context, one, type)).join(", ")})`;
    }
    if (type === "json") {
      context.problems.push("a schema that is not a number, a string or a boolean");
      return never;
    }
    for (const check of range.unstated) context.problems.push(`the check "${check}"`);
    const conditions = range.facets.map(({ facet, value }) => {
      const v = writtenOf(context, value, typeof value === "number" ? "decimal" : "string");
      switch (facet) {
        case "minInclusive":
          return `${of} >= ${v}`;
        case "minExclusive":
          return `${of} > ${v}`;
        case "maxInclusive":
          return `${of} <= ${v}`;
        case "maxExclusive":
          return `${of} < ${v}`;
        case "minLength":
          return `${lengthOf}(${of}) >= ${v}`;
        case "maxLength":
          return `${lengthOf}(${of}) <= ${v}`;
        case "pattern":
          context.problems.push(`the pattern ${value}`);
          return never;
      }
    });
    return conditions.length === 0 ? always : `(${conditions.join(" AND ")})`;
  };

  const exists = (
    context: Context,
    property: PropertyExpression,
    condition: (row: string) => string,
  ): string => {
    const row = alias(context, "p");
    return `EXISTS (SELECT 1 FROM (${pairsOf(context, property, new Set())}) ${row} WHERE ${condition(row)})`;
  };

  /**
   * Whether a property's pairs are exactly a column of its kind's row: it is
   * kept there, and no axiom adds a pair to it.
   */
  const onOwnRow = (property: NamedProperty, kind: KindTable | undefined): boolean =>
    kind !== undefined &&
    kind.columns.has(property.name) &&
    property.superPropertyOf.length === 0 &&
    property.inverseOf.length === 0 &&
    !property.characteristics.includes("Symmetric") &&
    !property.characteristics.includes("Transitive") &&
    ![...ontology.properties.values()].some(
      (other) =>
        other.name !== property.name &&
        (other.subPropertyOf.some(isNamed(property.name)) ||
          other.inverseOf.some(isNamed(property.name))),
    );

  /** What makes a row of a kind's table one of the kind: it was said to be, or it has a value. */
  const present = (kind: KindTable, row: string): string =>
    [
      `${row}"_declared" = 1`,
      ...[...kind.columns.entries()]
        .filter(([name]) => onOwnRow(ontology.properties.get(name)!, kind))
        .map(([, column]) => `${row}${quoted(column.name)} IS NOT NULL`),
    ].join(" OR ");

  /** One end of a named property's pairs: what a SQL expression is known to be read from. */
  interface End {
    readonly property: NamedProperty;
    readonly side: "subject" | "value";
  }
  /** The end of a named property that an end of a property expression is, where it is one. */
  const endOf = (expression: PropertyExpression, side: "subject" | "value"): ReadonlyArray<End> => {
    const other = side === "subject" ? "value" : "subject";
    const [property, at] =
      expression._tag === "Property"
        ? [expression, side]
        : expression._tag === "InverseOf" && expression.property._tag === "Property"
          ? [expression.property, other]
          : [undefined, side];
    const listed = property === undefined ? undefined : ontology.properties.get(property.name);
    return listed === undefined ? [] : [{ property: listed, side: at as "subject" | "value" }];
  };
  /**
   * Whether what is read from one of these ends is of the class for that
   * alone: a subject of a property is of its domain, and a value of its range,
   * which is one of the ways `memberOf` finds an individual of either.
   */
  const followsFrom = (
    ends: ReadonlyArray<End>,
    expression: ClassExpression,
    busy: ReadonlySet<string>,
  ): boolean =>
    expression._tag === "Class" &&
    !busy.has(expression.name) &&
    ends.some(({ property, side }) =>
      isNamed(expression.name)(side === "subject" ? property.domain : property.range),
    );
  /** The ends every individual of an expression is read from, when it is listed by `listOf`. */
  const endsOf = (expression: ClassExpression): ReadonlyArray<End> => {
    switch (expression._tag) {
      case "HasValue":
      case "HasSelf":
      case "SomeValuesFrom":
        return endOf(expression.property, "subject");
      case "MinCardinality":
      case "ExactCardinality":
        return expression.cardinality === 0 ? [] : endOf(expression.property, "subject");
      case "IntersectionOf":
        return expression.operands.flatMap(endsOf);
      default:
        return [];
    }
  };
  /** A condition on a value of a property, or nothing where every value meets it. */
  const ofFiller = (
    context: Context,
    property: PropertyExpression,
    filler: ClassExpression | undefined,
    of: string,
    busy: ReadonlySet<string>,
  ): string | undefined =>
    filler === undefined || followsFrom(endOf(property, "value"), filler, busy)
      ? undefined
      : conditionOf(context, filler, of, busy);

  /** Whether the SQL expression `of` is of a named class. */
  const memberOf = (
    context: Context,
    name: string,
    of: string,
    busy: ReadonlySet<string>,
  ): string => {
    if (busy.has(name)) return never;
    const within = new Set(busy).add(name);
    const parts: Array<string> = [];
    const kind = kindOf(name);
    if (kind) {
      const row = alias(context, "k");
      parts.push(
        `EXISTS (SELECT 1 FROM ${quoted(kind.table)} ${row} WHERE ${row}."id" = ${of} AND (${present(kind, `${row}.`)}))`,
      );
    }
    const said = declared.get(name);
    if (said) {
      const row = alias(context, "d");
      parts.push(`EXISTS (SELECT 1 FROM ${quoted(said.table)} ${row} WHERE ${row}."id" = ${of})`);
    }
    for (const definition of classOf(name)?.equivalentTo ?? []) {
      parts.push(conditionOf(context, definition, of, within));
    }
    for (const other of ontology.classes.values()) {
      if (other.name === name) continue;
      if (other.subClassOf.some(isNamed(name)) || other.equivalentTo.some(isNamed(name))) {
        parts.push(memberOf(context, other.name, of, within));
      }
    }
    for (const property of ontology.properties.values()) {
      if (isNamed(name)(property.domain) && !onOwnRow(property, kind)) {
        parts.push(exists(context, property, (row) => `${row}.subject = ${of}`));
      }
      if (isNamed(name)(property.range)) {
        parts.push(exists(context, property, (row) => `${row}.value = ${of}`));
      }
    }
    const real = parts.filter((part) => part !== never);
    return real.length === 0 ? never : `(${real.join(" OR ")})`;
  };

  const conditionOf = (
    context: Context,
    expression: ClassExpression,
    of: string,
    busy: ReadonlySet<string>,
  ): string => {
    switch (expression._tag) {
      case "Class":
        return memberOf(context, expression.name, of, busy);
      case "Datatype":
        return dataCondition(context, expression.schema, of);
      case "IntersectionOf":
        return expression.operands.length === 0
          ? always
          : `(${expression.operands.map((operand) => conditionOf(context, operand, of, busy)).join(" AND ")})`;
      case "UnionOf":
        return expression.operands.length === 0
          ? never
          : `(${expression.operands.map((operand) => conditionOf(context, operand, of, busy)).join(" OR ")})`;
      case "ComplementOf":
        return `NOT (${conditionOf(context, expression.operand, of, busy)})`;
      case "OneOf": {
        const type = typeOf(expression);
        return expression.individuals.length === 0
          ? never
          : `${of} IN (${expression.individuals.map((one) => literalOf(context, one, type)).join(", ")})`;
      }
      case "SomeValuesFrom":
        return exists(context, expression.property, (row) => {
          const filler = ofFiller(
            context,
            expression.property,
            expression.filler,
            `${row}.value`,
            busy,
          );
          return `${row}.subject = ${of}${filler === undefined ? "" : ` AND ${filler}`}`;
        });
      case "AllValuesFrom": {
        let held = false;
        const other = exists(context, expression.property, (row) => {
          const filler = ofFiller(
            context,
            expression.property,
            expression.filler,
            `${row}.value`,
            busy,
          );
          held = filler === undefined;
          return `${row}.subject = ${of} AND NOT (${filler})`;
        });
        // Every value is of the filler for being a value at all.
        return held ? always : `NOT ${other}`;
      }
      case "HasValue": {
        const range = rangeOf(expression.property);
        const value = literalOf(context, expression.value, typeOf(range));
        return exists(
          context,
          expression.property,
          (row) => `${row}.subject = ${of} AND ${row}.value = ${value}`,
        );
      }
      case "HasSelf":
        return exists(
          context,
          expression.property,
          (row) => `${row}.subject = ${of} AND ${row}.value = ${of}`,
        );
      case "MinCardinality":
      case "MaxCardinality":
      case "ExactCardinality": {
        const row = alias(context, "p");
        const filler = ofFiller(
          context,
          expression.property,
          expression.filler,
          `${row}.value`,
          busy,
        );
        const within = filler === undefined ? "" : ` AND ${filler}`;
        // An engine that answers a subquery with a join gives null, not 0, where nothing matches.
        const count = `COALESCE((SELECT COUNT(DISTINCT ${row}.value) FROM (${pairsOf(context, expression.property, new Set())}) ${row} WHERE ${row}.subject = ${of}${within}), 0)`;
        const comparison =
          expression._tag === "MinCardinality"
            ? ">="
            : expression._tag === "MaxCardinality"
              ? "<="
              : "=";
        return `${count} ${comparison} ${expression.cardinality}`;
      }
    }
  };

  const nothing = strict
    ? `SELECT n.id AS id FROM (SELECT CAST(NULL AS STRING) AS id) n WHERE ${never}`
    : `SELECT NULL AS id WHERE ${never}`;
  const unionOfIds = (context: Context, selects: ReadonlyArray<string>): string =>
    selects.length === 0
      ? nothing
      : selects
          .map((select) => {
            const l = alias(context, "l");
            return `SELECT ${col(l, "id")} FROM (${select}) ${l}`;
          })
          .join(" UNION ");

  /** The individuals of a named class, as rows of `id`. */
  const listNamed = (context: Context, name: string, busy: ReadonlySet<string>): string => {
    if (busy.has(name)) return nothing;
    const within = new Set(busy).add(name);
    const parts: Array<string> = [];
    const kind = kindOf(name);
    if (kind) {
      parts.push(
        `SELECT ${col("t", `"id"`)} AS id FROM ${from(quoted(kind.table), "t")} WHERE ${present(kind, strict ? "t." : "")}`,
      );
    }
    const said = declared.get(name);
    if (said) {
      parts.push(`SELECT ${col("t", `"id"`)} AS id FROM ${from(quoted(said.table), "t")}`);
    }
    for (const definition of classOf(name)?.equivalentTo ?? []) {
      const listed = listOf(context, definition, within);
      if (listed !== undefined) parts.push(listed);
    }
    for (const other of ontology.classes.values()) {
      if (other.name === name) continue;
      if (other.subClassOf.some(isNamed(name)) || other.equivalentTo.some(isNamed(name))) {
        parts.push(listNamed(context, other.name, within));
      }
    }
    for (const property of ontology.properties.values()) {
      const domain = isNamed(name)(property.domain) && !onOwnRow(property, kind);
      const range = isNamed(name)(property.range);
      if (!domain && !range) continue;
      const pairs = extension(context, property.name, new Set());
      for (const [is, column] of [
        [domain, "subject"],
        [range, "value"],
      ] as const) {
        if (!is) continue;
        const p = alias(context, "p");
        parts.push(`SELECT ${col(p, column)} AS id FROM (${pairs}) ${p}`);
      }
    }
    return unionOfIds(context, parts);
  };

  const filtered = (
    context: Context,
    listed: string,
    expression: ClassExpression,
    busy: ReadonlySet<string>,
  ): string => {
    const row = alias(context, "m");
    return `SELECT ${row}.id AS id FROM (${listed}) ${row} WHERE ${conditionOf(context, expression, `${row}.id`, busy)}`;
  };

  /**
   * The subjects that hold a value the expression asks for, read from the
   * property's pairs once: its values are filtered and counted as they are
   * read, not asked for again of each subject.
   */
  const subjectsHolding = (
    context: Context,
    expression:
      | Extract<ClassExpression, { readonly _tag: "SomeValuesFrom" | "HasSelf" }>
      | Extract<ClassExpression, { readonly cardinality: number }>,
    busy: ReadonlySet<string>,
  ): string => {
    const row = alias(context, "p");
    const pairs = `(${pairsOf(context, expression.property, new Set())}) ${row}`;
    if (expression._tag === "HasSelf") {
      return `SELECT DISTINCT ${row}.subject AS id FROM ${pairs} WHERE ${row}.subject = ${row}.value`;
    }
    const filler = ofFiller(context, expression.property, expression.filler, `${row}.value`, busy);
    const where = filler === undefined ? "" : ` WHERE ${filler}`;
    if (expression._tag === "SomeValuesFrom") {
      return `SELECT DISTINCT ${row}.subject AS id FROM ${pairs}${where}`;
    }
    const comparison = expression._tag === "MinCardinality" ? ">=" : "=";
    return `SELECT ${row}.subject AS id FROM ${pairs}${where} GROUP BY ${row}.subject HAVING COUNT(DISTINCT ${row}.value) ${comparison} ${expression.cardinality}`;
  };

  const ofDomain = (
    context: Context,
    expression: ClassExpression & { readonly property: PropertyExpression },
    busy: ReadonlySet<string>,
  ): string | undefined => {
    const domain = listOf(context, domainOf(expression.property), busy);
    return domain === undefined ? undefined : filtered(context, domain, expression, busy);
  };

  /** How few individuals an expression is likely to name: the fewer, the lower. */
  const selectivity = (expression: ClassExpression): number => {
    switch (expression._tag) {
      case "OneOf":
        return 0;
      case "HasValue":
        return 1;
      case "HasSelf":
      case "SomeValuesFrom":
      case "MinCardinality":
      case "ExactCardinality":
        return 2;
      case "IntersectionOf":
        return Math.min(...expression.operands.map(selectivity));
      case "Class":
        return 3;
      default:
        return 4;
    }
  };

  /** The individuals of a class, as rows of `id`. `undefined` when they cannot be listed. */
  const listOf = (
    context: Context,
    expression: ClassExpression,
    busy: ReadonlySet<string>,
  ): string | undefined => {
    switch (expression._tag) {
      case "Class":
        return listNamed(context, expression.name, busy);
      case "Datatype":
      case "ComplementOf":
        return undefined;
      case "OneOf": {
        const type = typeOf(expression);
        return expression.individuals.length === 0
          ? nothing
          : expression.individuals
              .map((one) => `SELECT ${literalOf(context, one, type)} AS id`)
              .join(" UNION ");
      }
      case "IntersectionOf": {
        // The part that names the fewest is listed, and the others are asked of each it gives.
        const fewestFirst = [...expression.operands].sort(
          (one, other) => selectivity(one) - selectivity(other),
        );
        for (const operand of fewestFirst) {
          const listed = listOf(context, operand, busy);
          if (listed === undefined) continue;
          // What was listed is of that operand already: only the others are asked.
          // And what follows from where it was read needs no asking either.
          const ends = endsOf(operand);
          const others = expression.operands.filter(
            (other) => other !== operand && !followsFrom(ends, other, busy),
          );
          const row = alias(context, "m");
          const conditions = others.map((other) => conditionOf(context, other, `${row}.id`, busy));
          return conditions.length === 0
            ? listed
            : `SELECT ${row}.id AS id FROM (${listed}) ${row} WHERE ${conditions.join(" AND ")}`;
        }
        return undefined;
      }
      case "UnionOf": {
        const parts: Array<string> = [];
        for (const operand of expression.operands) {
          const listed = listOf(context, operand, busy);
          if (listed === undefined) return undefined;
          parts.push(listed);
        }
        return unionOfIds(context, parts);
      }
      case "HasValue": {
        // Found by the value, which the column or pair table is indexed by.
        const row = alias(context, "p");
        const range = rangeOf(expression.property);
        const value = literalOf(context, expression.value, typeOf(range));
        return `SELECT DISTINCT ${row}.subject AS id FROM (${pairsOf(context, expression.property, new Set())}) ${row} WHERE ${row}.value = ${value}`;
      }
      case "SomeValuesFrom":
      case "HasSelf":
        return subjectsHolding(context, expression, busy);
      case "AllValuesFrom":
      case "MaxCardinality":
        // One with no value at all is among them, so the whole domain is asked.
        return ofDomain(context, expression, busy);
      case "MinCardinality":
      case "ExactCardinality":
        return expression.cardinality === 0
          ? ofDomain(context, expression, busy)
          : subjectsHolding(context, expression, busy);
    }
  };

  const query = (build: (context: Context) => string, kept?: Slots): Query => {
    const context: Context = { problems: [], next: 0, slots: kept };
    const sql = build(context);
    return { sql, problems: [...new Set(context.problems)] };
  };

  // ------------------------------------------------------------------- views
  const views: Array<View> = [];
  const withoutView: Array<{ term: string; reason: string }> = [];
  for (const cls of ontology.classes.values()) {
    if (!isComputed(cls)) continue;
    const listed = query((context) => listNamed(context, cls.name, new Set()));
    if (listed.problems.length > 0) {
      withoutView.push({
        term: cls.name,
        reason: `SQL cannot state ${listed.problems.join(", ")}`,
      });
    } else {
      views.push({ name: take(sqlName(cls.name), cls.name), term: cls.name, select: listed.sql });
    }
  }

  return {
    ontology,
    dialect,
    tables,
    views,
    withoutView,
    problems: layoutProblems,
    typeOf,
    storageOf: (property) => {
      const pairs = pairTables.get(property.name);
      if (pairs) return { _tag: "Pairs", table: pairs };
      for (const kind of kinds.values()) {
        const column = kind.columns.get(property.name);
        if (column) return { _tag: "Column", table: kind.table, column, id: kind.id };
      }
      // A property the ontology does not list is kept as pairs of text.
      return {
        _tag: "Pairs",
        table: { table: sqlName(property.name), subject: "string", value: "string" },
      };
    },
    declaredIn: (cls) => {
      const kind = kindOf(cls.name);
      if (kind) return { _tag: "Kind", table: kind.table, id: kind.id };
      const said = declared.get(cls.name);
      return said ? { _tag: "Declared", table: said.table, id: said.id } : undefined;
    },
    literal: (value, type, kept) => query((context) => literalOf(context, value, type), kept),
    members: (expression, kept) => {
      let listable = true;
      const made = query((context) => {
        const listed = listOf(context, expression, new Set());
        if (listed === undefined) listable = false;
        return listed ?? nothing;
      }, kept);
      return listable ? made : undefined;
    },
    has: (expression, individual, kept) =>
      query((context) => {
        const of = literalOf(context, individual, typeOf(expression));
        return `SELECT CASE WHEN ${conditionOf(context, expression, of, new Set())} THEN 1 ELSE 0 END AS ok`;
      }, kept),
    hasEach: (expressions, individual, kept) =>
      query(
        (context) =>
          `SELECT ${expressions
            .map(
              (expression, index) =>
                `CASE WHEN ${conditionOf(context, expression, literalOf(context, individual, typeOf(expression)), new Set())} THEN 1 ELSE 0 END AS ok${index}`,
            )
            .join(", ")}`,
        kept,
      ),
    pairs: (property, kept) => query((context) => pairsOf(context, property, new Set()), kept),
    condition: (expression, of) =>
      query((context) => conditionOf(context, expression, of, new Set())),
  };
};

/**
 * The statements that make an ontology's tables, indexes and views in an
 * empty database, in the order to run them.
 */
export const statements = (compiled: Compiled): ReadonlyArray<string> => {
  const { dialect } = compiled;
  const out: Array<string> = [];
  for (const table of compiled.tables) {
    const columns = [
      ...table.key.map(
        (column) => `${quoted(column.name)} ${columnType(column.type, dialect, true)} NOT NULL`,
      ),
      ...table.columns.map((column) =>
        column.name === "_declared"
          ? dialect === "spanner"
            ? `"_declared" INT64 NOT NULL DEFAULT (0)`
            : `"_declared" INTEGER NOT NULL DEFAULT 0`
          : `${quoted(column.name)} ${columnType(column.type, dialect, table.indexed.includes(column.name))}`,
      ),
      // Spanner names a table's key after its columns, not among them.
      ...(dialect === "spanner"
        ? []
        : [`PRIMARY KEY (${table.key.map((column) => quoted(column.name)).join(", ")})`]),
      // MySQL has no CREATE INDEX IF NOT EXISTS: its indexes are made with the table.
      ...(dialect === "mysql"
        ? table.indexed.map(
            (column) => `INDEX ${quoted(`${table.name}_${column}`)} (${quoted(column)})`,
          )
        : []),
    ];
    out.push(
      `CREATE TABLE IF NOT EXISTS ${quoted(table.name)} (${columns.join(", ")})` +
        (dialect === "spanner"
          ? ` PRIMARY KEY (${table.key.map((column) => quoted(column.name)).join(", ")})`
          : ""),
    );
    for (const column of dialect === "mysql" ? [] : table.indexed) {
      out.push(
        `CREATE INDEX IF NOT EXISTS ${quoted(`${table.name}_${column}`)} ON ${quoted(table.name)} (${quoted(column)})`,
      );
    }
  }
  for (const view of compiled.views) {
    if (dialect === "spanner") {
      // A view of Spanner says whose rights it reads with.
      out.push(
        `CREATE OR REPLACE VIEW ${quoted(view.name)} SQL SECURITY INVOKER AS ${view.select}`,
      );
    } else if (dialect !== "sqlite") {
      out.push(`CREATE OR REPLACE VIEW ${quoted(view.name)} AS ${view.select}`);
    } else {
      out.push(`DROP VIEW IF EXISTS ${quoted(view.name)}`);
      out.push(`CREATE VIEW ${quoted(view.name)} AS ${view.select}`);
    }
  }
  return out;
};

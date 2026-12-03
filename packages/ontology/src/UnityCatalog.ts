/**
 * An ontology in Unity Catalog: the lake's table is registered there, and
 * what the ontology's words mean is kept with it.
 *
 * ```typescript
 * import * as OntologyUnityCatalog from "@alchemy.run/ontology/UnityCatalog";
 * ```
 *
 * @module
 */
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as Redacted from "effect/Redacted";
import { termOf } from "./Expression.ts";
import { describe } from "./Manchester.ts";
import type { Terms } from "./Vocabulary.ts";

/** Unity Catalog could not be reached, or refused a call. */
export class UnityCatalogError extends Data.TaggedError("UnityCatalogError")<{
  readonly message: string;
  readonly cause?: unknown;
}> {}

/** The columns of a lake's table, as Unity Catalog describes a column. */
const columns = (
  [
    ["term", "string", "STRING", false, "The property, or the class, the row is about."],
    ["subject", "string", "STRING", false, "The individual, as text."],
    ["op", "string", "STRING", false, "assert, retract, declare, undeclare, or event."],
    ["text", "string", "STRING", true, "The value, when it is a text; an event's fields, as JSON."],
    ["integer", "long", "LONG", true, "The value, when it is an integer."],
    ["decimal", "double", "DOUBLE", true, "The value, when it is a decimal number."],
    ["boolean", "boolean", "BOOLEAN", true, "The value, when it is a boolean."],
    ["seq", "long", "LONG", false, "The row's place among the rows of its term and subject."],
    ["at", "long", "LONG", false, "When it was said, in milliseconds since the epoch."],
  ] as const
).map(([name, type, typeName, nullable, comment], position) => ({
  name,
  type_text: type === "long" ? "bigint" : type,
  type_json: JSON.stringify({ name, type, nullable, metadata: {} }),
  type_name: typeName,
  position,
  nullable,
  comment,
}));

/** Whether two records say the same of the same keys. */
const sameEntries = (a: Readonly<Record<string, string>>, b: Readonly<Record<string, string>>) =>
  Object.keys(a).length === Object.keys(b).length &&
  Object.entries(a).every(([key, value]) => b[key] === value);

interface Registered {
  readonly comment?: string | null;
  readonly properties?: Readonly<Record<string, string>> | null;
  readonly storage_location?: string | null;
  readonly data_source_format?: string | null;
}

/**
 * Register an ontology's lake in Unity Catalog: a schema named after the
 * ontology, and in it the lake's table, with a comment on each column. Each
 * class and property is a property of the table, `term.<name>`, holding its
 * definition as `Ontology.describe` writes it, so whoever finds the table
 * in the catalog reads what its rows mean.
 *
 * Unity Catalog has no glossary: the definitions are kept on the table they
 * describe. Running it again brings the catalog up to date: a term taken
 * out of the ontology is taken off the table.
 *
 * It speaks Unity Catalog's REST API: the open-source server, or a
 * Databricks workspace.
 *
 * **Example:** Register the bank's lake
 * ```typescript
 * yield* OntologyUnityCatalog.publish(BankOntology, {
 *   url: "https://unity.internal",
 *   token: Config.Redacted("UNITY_CATALOG_TOKEN"),
 *   catalog: "unity",
 *   storageLocation: "s3://bank-lake/bank/facts",
 *   description: "What the bank's words mean.",
 * });
 * ```
 */
export const publish = Effect.fn(function* (
  ontology: Terms,
  options: {
    /** The server's address, such as `https://unity.internal`. */
    readonly url: string;
    /** A token of whoever registers the table, where the server asks for one. */
    readonly token?: string | Redacted.Redacted<string>;
    /** The catalog the schema is made in. It must exist. */
    readonly catalog: string;
    /**
     * The schema's name.
     * @default the ontology's name, in lowercase
     */
    readonly schema?: string;
    /**
     * The table's name.
     * @default "facts"
     */
    readonly table?: string;
    /** Where the lake's table keeps its files, such as `s3://bank-lake/bank/facts`. */
    readonly storageLocation: string;
    /**
     * The format of the table's data files. An Iceberg table's are Parquet.
     * @default "PARQUET"
     */
    readonly format?: string;
    /** What the ontology covers. */
    readonly description?: string;
  },
) {
  const client = yield* HttpClient.HttpClient;
  const { name, namespace, classes, properties } = termOf(ontology);
  const base = `${options.url.replace(/\/+$/, "")}/api/2.1/unity-catalog`;
  const schema = options.schema ?? name.toLowerCase().replaceAll(/[^a-z0-9_]/g, "_");
  const table = options.table ?? "facts";
  const token =
    options.token !== undefined && Redacted.isRedacted(options.token)
      ? Redacted.value(options.token)
      : options.token;

  const call = Effect.fn(function* (
    what: string,
    request: HttpClientRequest.HttpClientRequest,
    missing: ReadonlyArray<string> = [],
  ) {
    const refused = (cause: unknown, detail?: string) =>
      new UnityCatalogError({
        message: `Unity Catalog refused to ${what}${detail ? `: ${detail}` : "."}`,
        cause,
      });
    const response = yield* client
      .execute(token === undefined ? request : HttpClientRequest.bearerToken(request, token))
      .pipe(Effect.mapError((cause) => refused(cause)));
    const text = yield* response.text.pipe(Effect.mapError((cause) => refused(cause)));
    const ok = response.status >= 200 && response.status < 300;
    const body = yield* Effect.try({
      try: () => (text === "" ? {} : JSON.parse(text)) as Record<string, unknown>,
      catch: (cause) => refused(cause, `status ${response.status}`),
    }).pipe(
      // A call that returns nothing of use, such as a delete, may answer with text.
      Effect.catch((error) =>
        ok ? Effect.succeed({} as Record<string, unknown>) : Effect.fail(error),
      ),
    );
    if (ok) return body;
    // What is not there is an answer, not a failure.
    if (typeof body.error_code === "string" && missing.includes(body.error_code)) return undefined;
    return yield* refused(
      body,
      typeof body.message === "string" ? body.message : `status ${response.status}`,
    );
  });
  const json = (request: HttpClientRequest.HttpClientRequest, body: unknown) =>
    HttpClientRequest.bodyJsonUnsafe(request, body);

  const comment = options.description ?? `The lake of the ontology ${name}.`;
  const found = yield* call(
    `read the schema ${schema}`,
    HttpClientRequest.get(`${base}/schemas/${options.catalog}.${schema}`),
    ["SCHEMA_NOT_FOUND", "NOT_FOUND"],
  );
  if (found === undefined) {
    yield* call(
      `make the schema ${schema}`,
      json(HttpClientRequest.post(`${base}/schemas`), {
        name: schema,
        catalog_name: options.catalog,
        comment,
        properties: { ontology: name, "ontology.namespace": namespace },
      }),
    );
  } else if ((found as Registered).comment !== comment) {
    yield* call(
      `describe the schema ${schema}`,
      json(HttpClientRequest.patch(`${base}/schemas/${options.catalog}.${schema}`), { comment }),
    );
  }

  const defined: Record<string, string> = { ontology: name, "ontology.namespace": namespace };
  for (const term of [...classes.values(), ...properties.values()]) {
    defined[`term.${term.name}`] = [term.annotations.description, describe(term)]
      .filter((part) => part !== undefined)
      .join("\n\n");
  }
  const wanted = {
    name: table,
    catalog_name: options.catalog,
    schema_name: schema,
    table_type: "EXTERNAL",
    data_source_format: options.format ?? "PARQUET",
    storage_location: options.storageLocation,
    comment,
    properties: defined,
    columns,
  };
  const fullName = `${options.catalog}.${schema}.${table}`;
  const registered = (yield* call(
    `read the table ${fullName}`,
    HttpClientRequest.get(`${base}/tables/${fullName}`),
    ["TABLE_NOT_FOUND", "NOT_FOUND"],
  )) as Registered | undefined;
  const same =
    registered !== undefined &&
    registered.comment === wanted.comment &&
    registered.data_source_format === wanted.data_source_format &&
    registered.storage_location?.replace(/\/+$/, "") ===
      wanted.storage_location.replace(/\/+$/, "") &&
    sameEntries(registered.properties ?? {}, defined);
  if (!same) {
    // Unity Catalog changes nothing of a table: it is registered again. Its files are not touched.
    if (registered !== undefined) {
      yield* call(
        `register the table ${fullName} again`,
        HttpClientRequest.delete(`${base}/tables/${fullName}`),
        ["TABLE_NOT_FOUND", "NOT_FOUND"],
      );
    }
    yield* call(
      `register the table ${fullName}`,
      json(HttpClientRequest.post(`${base}/tables`), wanted),
    );
  }
  return { catalog: options.catalog, schema, table, fullName, changed: !same };
});

import * as Lake from "@alchemy.run/ontology/Lake";
import * as OntologySql from "@alchemy.run/ontology/Sql";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as Layer from "effect/Layer";
import * as Schedule from "effect/Schedule";
import { SqlClient } from "effect/sql/SqlClient";
import { storeCases } from "./storeCases.ts";

type Relation = { readonly kind: string; readonly name: string };

/**
 * Every table and view of the database the client is connected to, dropped:
 * each case starts with no facts.
 */
export const reset = Effect.gen(function* () {
  const sql = yield* SqlClient;
  const relations = yield* sql.onDialectOrElse({
    pg: () =>
      sql.unsafe<Relation>(
        `SELECT 'VIEW' AS kind, viewname AS name FROM pg_views WHERE schemaname = current_schema() ` +
          `UNION ALL SELECT 'TABLE' AS kind, tablename AS name FROM pg_tables WHERE schemaname = current_schema()`,
      ),
    mysql: () =>
      sql.unsafe<Relation>(
        `SELECT CASE table_type WHEN 'VIEW' THEN 'VIEW' ELSE 'TABLE' END AS kind, table_name AS name ` +
          `FROM information_schema.tables WHERE table_schema = DATABASE()`,
      ),
    orElse: () =>
      sql.unsafe<Relation>(
        `SELECT upper(type) AS kind, name FROM sqlite_master WHERE type IN ('view', 'table') ` +
          `AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '\\_cf\\_%' ESCAPE '\\' AND name NOT LIKE 'd1_%' ` +
          `AND name NOT LIKE '%alchemy_migrations%'`,
      ),
  });
  const quote = sql.onDialectOrElse({
    mysql: () => (name: string) => `\`${name}\``,
    orElse: () => (name: string) => `"${name}"`,
  });
  const cascade = sql.onDialectOrElse({ pg: () => " CASCADE", orElse: () => "" });
  // A view goes before the table it reads.
  for (const kind of ["VIEW", "TABLE"]) {
    for (const relation of relations) {
      if (String(relation.kind).toUpperCase() !== kind) continue;
      yield* sql.unsafe(`DROP ${kind} IF EXISTS ${quote(String(relation.name))}${cascade}`);
    }
  }
});

/**
 * The store cases, once with the facts kept in tables and once with every
 * statement kept as a row of a lake's table.
 */
export const relationalCases: ReadonlyArray<
  readonly [string, Effect.Effect<void, unknown, SqlClient>]
> = [
  ...Object.entries(storeCases).map(
    ([name, run]) =>
      [
        name,
        Effect.flatMap(SqlClient, (sql) =>
          run((ontology) =>
            OntologySql.Store(ontology).pipe(Layer.provide(Layer.succeed(SqlClient, sql))),
          ),
        ),
      ] as const,
  ),
  ...Object.entries(storeCases).map(
    ([name, run]) =>
      [
        `lake, ${name}`,
        Effect.flatMap(SqlClient, (sql) =>
          run((ontology) =>
            Lake.Store(ontology).pipe(Layer.provide(Layer.succeed(SqlClient, sql))),
          ),
        ),
      ] as const,
  ),
];

/** What one case found: its name, and how it failed if it did. */
export interface Outcome {
  readonly name: string;
  readonly failed?: string;
}

/** Run one case on an empty database. */
export const runCase = (n: number): Effect.Effect<Outcome, never, SqlClient> =>
  Effect.gen(function* () {
    const [name, run] = relationalCases[n]!;
    const exit = yield* Effect.exit(Effect.andThen(reset, run));
    return {
      name,
      failed: exit._tag === "Failure" ? String(exit.cause).slice(0, 4000) : undefined,
    };
  });

/** Run every case, and say which failed. */
export const runCases: Effect.Effect<ReadonlyArray<string>, never, SqlClient> = Effect.gen(
  function* () {
    const failed: Array<string> = [];
    for (let n = 0; n < relationalCases.length; n++) {
      const outcome = yield* runCase(n);
      if (outcome.failed !== undefined) failed.push(`${outcome.name}: ${outcome.failed}`);
    }
    return failed;
  },
);

class NotReady extends Data.TaggedError("NotReady")<{ readonly message: string }> {}

// A fresh URL takes a moment to serve.
export const json = (url: string) =>
  HttpClient.execute(HttpClientRequest.get(url)).pipe(
    Effect.flatMap((response) =>
      response.status === 200
        ? response.json
        : Effect.flatMap(response.text, (body) =>
            Effect.fail(new NotReady({ message: `${response.status}: ${body.slice(0, 2000)}` })),
          ),
    ),
    Effect.retry({
      while: (e) => e._tag === "NotReady",
      schedule: Schedule.spaced("3 seconds"),
      times: 8,
    }),
  );

/** Every case a deployed fixture runs under `path`, and which of them failed. */
export const failuresOf = (url: string, path: string) =>
  Effect.gen(function* () {
    const { cases } = (yield* json(url)) as { readonly cases: number };
    const failed: Array<string> = [];
    for (let n = 0; n < cases; n++) {
      const outcome = (yield* json(`${url}${path}/${n}`)) as unknown as Outcome;
      if (outcome.failed !== undefined) failed.push(`${outcome.name}: ${outcome.failed}`);
    }
    return failed;
  });

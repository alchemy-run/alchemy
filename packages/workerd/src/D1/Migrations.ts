import {
  diffMigrations,
  MigrationError,
  migrationsAttrs,
  runMigrations,
  stampedOf,
  validateMigrationSource,
  type MigrationAttributes,
  type MigrationSource,
  type SqlExecutor,
} from "@alchemy.run/sql/Migrations";
import { isResolved } from "alchemy/Diff";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as Redacted from "effect/Redacted";
import * as Schedule from "effect/Schedule";
import type { AdminRequest, AdminResponse } from "../internal/Admin.ts";
import type { Providers } from "../Providers.ts";

/** One database's migrations, as the pool that serves it collected them. */
export interface DatabaseMigrationsTarget {
  /** The database's name. */
  database: string;
  /** The directory its migration files are in. */
  dir: string;
  /** The table their history is kept in. */
  table?: string | undefined;
  /** Migration source to adopt instead of auto-detecting. */
  source?: MigrationSource | undefined;
}

export interface DatabaseMigrationsProps {
  /** Where the pool's admin Worker answers. */
  url: string;
  /** The pool's admin token. */
  token: Redacted.Redacted<string>;
  /**
   * An attribute of the service that runs the pool's nodes, so the
   * migrations run once the nodes that serve the databases are rolled out.
   */
  nodes?: unknown;
  /** Every database of the pool that declared `migrations`. */
  databases: DatabaseMigrationsTarget[];
}

/**
 * The migrations of a pool's D1 databases. A pool declares one, after its
 * nodes, and it applies what each `Workerd.D1.Database` declared through
 * the pool's admin Worker: a database exists only once a node serves it.
 *
 * @internal
 */
export interface DatabaseMigrations extends Resource<
  "Workerd.D1.Migrations",
  DatabaseMigrationsProps,
  {
    /** What was applied to each database, by its name. */
    databases: Record<string, MigrationAttributes>;
  },
  never,
  Providers
> {}

/** @internal */
export const DatabaseMigrations = Resource<DatabaseMigrations>("Workerd.D1.Migrations");

const failed = (database: string, message: string, options?: { transient?: boolean }) =>
  new MigrationError({
    message: `D1 database '${database}': ${message}`,
    ...(options?.transient ? { transient: true } : {}),
  });

/** Send one request to the pool's admin Worker, failing with the database's own message. */
const send = (props: DatabaseMigrationsProps, request: AdminRequest) =>
  Effect.gen(function* () {
    const client = yield* HttpClient.HttpClient;
    const response = yield* HttpClientRequest.post(props.url).pipe(
      HttpClientRequest.bearerToken(Redacted.value(props.token)),
      HttpClientRequest.bodyJsonUnsafe(request),
      client.execute,
      // The request may never have reached the database.
      Effect.mapError((cause) => failed(request.database, String(cause), { transient: true })),
    );
    const body = yield* response.json.pipe(
      Effect.mapError(() =>
        failed(request.database, `the pool answered ${response.status}`, { transient: true }),
      ),
    );
    const answer = body as AdminResponse;
    // A SQL error inside a 200 is a failure, as the database reported it.
    if (!answer.ok) {
      return yield* failed(request.database, answer.error, { transient: response.status >= 500 });
    }
    return answer.rows;
  }).pipe(Effect.provide(FetchHttpClient.layer));

const executorOf = (props: DatabaseMigrationsProps, database: string): SqlExecutor => ({
  dialect: "sqlite",
  query: (sql, params) => send(props, { database, sql, params: params ?? [] }),
  // D1 commits a batch as one transaction.
  batch: (statements) =>
    send(props, {
      database,
      batch: statements.map((statement) => statement.trim()).filter((each) => each.length > 0),
    }).pipe(Effect.asVoid),
});

/**
 * Wait until the pool's nodes serve the database: the nodes of a rollout
 * are replaced one at a time, and the first ones still run the
 * configuration from before the database was declared.
 */
const waitUntilServed = (props: DatabaseMigrationsProps, database: string) =>
  send(props, { database, sql: "select 1" }).pipe(
    Effect.retry({ schedule: Schedule.spaced("2 seconds"), times: 30 }),
  );

/** @internal */
export const DatabaseMigrationsProvider = () =>
  Provider.succeed(DatabaseMigrations, {
    // Pending files, or a history table that moved, update in place. The
    // nodes rolling out is no reason to run anything: `nodes` only orders
    // this after them, so a plan whose files are all applied is a no-op.
    diff: ({ news, olds, output }) =>
      Effect.gen(function* () {
        // `nodes` is unresolved whenever the nodes roll out; the rest decides.
        const props = news as { [K in keyof DatabaseMigrationsProps]: unknown };
        if (!isResolved(props.databases)) {
          return undefined;
        }
        const databases = props.databases as DatabaseMigrationsTarget[];
        for (const target of databases) {
          yield* validateMigrationSource("sqlite", target.source);
        }
        if (output === undefined || !isResolved(props.url)) {
          return undefined;
        }
        for (const target of databases) {
          const pending = yield* diffMigrations({
            news: {
              migrations: {
                dir: target.dir,
                table: target.table,
                source: target.source,
              },
            },
            output: output.databases[target.database],
          });
          if (pending) return { action: "update" } as const;
        }
        const same =
          props.url === olds.url &&
          databases.length === Object.keys(output.databases).length &&
          databases.every((target) => output.databases[target.database] !== undefined);
        return same ? ({ action: "noop" } as const) : undefined;
      }),
    reconcile: ({ news, output }) =>
      Effect.gen(function* () {
        const databases: Record<string, MigrationAttributes> = {};
        for (const target of news.databases) {
          const input = {
            dir: target.dir,
            table: target.table,
            source: target.source,
          };
          const prior = output?.databases[target.database];
          yield* validateMigrationSource("sqlite", target.source);
          yield* waitUntilServed(news, target.database);
          const run = yield* runMigrations({
            input,
            stamped: stampedOf(prior),
            withExecutor: (apply) => apply(executorOf(news, target.database)),
          });
          databases[target.database] = migrationsAttrs({ input, run, output: prior });
        }
        return { databases };
      }),
    // A database's tables go with the pool's bucket: there is nothing to undo.
    delete: () => Effect.void,
  });

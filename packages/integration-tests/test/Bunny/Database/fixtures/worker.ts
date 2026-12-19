import * as Bunny from "@alchemy.run/bunny";
import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Drizzle from "@alchemy.run/drizzle/LibSQL";
import * as SQL from "@alchemy.run/sql/SQLite";
import * as database from "@distilled.cloud/bunny/database";
import { createClient } from "@libsql/client/web";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import { eq } from "drizzle-orm";
import { integer, sqliteTable, text } from "drizzle-orm/sqlite-core";
import * as Cause from "effect/Cause";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import { HttpServerRequest } from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";

/** One migration creates `notes`; the path is relative to where the deploy runs. */
export const Db = Bunny.Database.Database("BindingsDb", {
  migrations: "test/Bunny/Database/fixtures/migrations",
});

const notes = sqliteTable("notes", {
  id: integer("id").primaryKey(),
  body: text("body").notNull(),
});

/** What `@libsql/client` threw, with the database's own message. */
class ClientError extends Data.TaggedError("ClientError")<{
  readonly message: string;
  readonly code?: string;
}> {}

/**
 * A Cloudflare Worker using the Bunny Database bindings. One route per
 * behaviour; each answers `{ ok, result }` or `{ ok, tag, error }` so the test
 * sees the typed error a failure carries.
 */
export default class DatabaseBindingsWorker extends Cloudflare.Worker<DatabaseBindingsWorker>()(
  "BunnyDatabaseBindingsWorker",
  { main: import.meta.url, compatibility: { flags: ["nodejs_compat"] } },
  Effect.gen(function* () {
    const db = yield* Db;
    const conn = yield* Bunny.Database.Connect(db);
    const readOnly = yield* Bunny.Database.Connect(db, { authorization: "read-only" });
    const sql = yield* SQL.LibSQL(conn);
    const readOnlySql = yield* SQL.LibSQL(readOnly);
    const drizzle = yield* Drizzle.LibSQL(conn);
    const getUsage = yield* Bunny.Database.GetUsage(db);
    const getStatistics = yield* Bunny.Database.GetStatistics(db);

    // Outside the bindings' grant: the host's scoped key may read this
    // database's statistics, not its settings.
    const getDatabase = yield* Bunny.BunnyBindings.withCredentials(database.getDatabaseV3);
    const databaseId = yield* db.databaseId;

    const respond = <A, E extends { readonly _tag: string }>(
      effect: Effect.Effect<A, E, RuntimeContext>,
    ) =>
      effect.pipe(
        Effect.flatMap((result) => HttpServerResponse.json({ ok: true, result })),
        Effect.catch((error) =>
          HttpServerResponse.json({ ok: false, tag: error._tag, error: String(error) }),
        ),
        Effect.catchCause((cause) =>
          HttpServerResponse.json(
            { ok: false, tag: "Defect", error: Cause.pretty(cause) },
            { status: 500 },
          ),
        ),
      );

    /** Run one statement with `@libsql/client` over a bound connection. */
    const execute = (source: Bunny.Database.ConnectClient, statement: string) =>
      Effect.gen(function* () {
        const url = yield* source.url;
        const authToken = yield* source.authToken;
        const client = createClient({ url, authToken: Redacted.value(authToken) });
        return yield* Effect.tryPromise({
          try: () => client.execute(statement),
          catch: (cause) =>
            new ClientError({
              message: `${String(cause)} ${cause instanceof Error ? String(cause.cause ?? "") : ""}`,
              code: cause instanceof Error && "code" in cause ? String(cause.code) : undefined,
            }),
        }).pipe(Effect.ensuring(Effect.sync(() => client.close())));
      });

    const fingerprint = (token: Redacted.Redacted<string>) =>
      Effect.promise(() =>
        crypto.subtle.digest("SHA-256", new TextEncoder().encode(Redacted.value(token))),
      ).pipe(Effect.map((digest) => Buffer.from(digest).toString("hex")));

    return {
      fetch: Effect.gen(function* () {
        const request = yield* HttpServerRequest;
        const url = new URL(request.url, "http://worker");
        const body = url.searchParams.get("body") ?? "from-worker";
        const range = {
          from: url.searchParams.get("from") ?? "",
          to: url.searchParams.get("to") ?? "",
        };
        switch (url.pathname) {
          case "/connect/insert":
            return yield* respond(
              Effect.gen(function* () {
                yield* sql`INSERT INTO notes (body) VALUES (${body})`;
                const rows = yield* sql<{
                  n: number;
                }>`SELECT count(*) AS n FROM notes WHERE body = ${body}`;
                return { count: rows[0]?.n };
              }),
            );
          case "/connect/drizzle":
            return yield* respond(
              Effect.gen(function* () {
                yield* drizzle.insert(notes).values({ body });
                const rows = yield* drizzle.select().from(notes).where(eq(notes.body, body));
                return { bodies: rows.map((row) => row.body) };
              }),
            );
          case "/connect/client":
            return yield* respond(
              Effect.map(execute(conn, "SELECT count(*) AS n FROM notes"), (result) => ({
                count: Number(result.rows[0]?.n),
              })),
            );
          case "/connect/tokens":
            // Fingerprints, so the test can tell a token was kept or minted
            // again without seeing it.
            return yield* respond(
              Effect.gen(function* () {
                const full = yield* conn.authToken;
                const read = yield* readOnly.authToken;
                const fullAccess = yield* fingerprint(full);
                const readOnlyToken = yield* fingerprint(read);
                const libsqlUrl = yield* conn.url;
                return { fullAccess, readOnly: readOnlyToken, url: libsqlUrl };
              }),
            );
          case "/readonly/select":
            return yield* respond(
              Effect.map(readOnlySql<{ n: number }>`SELECT count(*) AS n FROM notes`, (rows) => ({
                count: rows[0]?.n,
              })),
            );
          case "/readonly/insert":
            return yield* respond(
              execute(readOnly, "INSERT INTO notes (body) VALUES ('read-only-write')"),
            );
          case "/usage":
            return yield* respond(getUsage(range));
          case "/statistics":
            return yield* respond(
              Effect.map(getStatistics(range), (stats) => ({
                charts: Object.keys(stats).sort(),
                queryCount: stats.QueryCount.Data,
                latency: Object.keys(stats.Latency.Data).sort(),
              })),
            );
          case "/account/database":
            return yield* respond(
              Effect.gen(function* () {
                const db_id = yield* databaseId;
                const found = yield* getDatabase({ db_id });
                return { name: found.Db.Name };
              }),
            );
          default:
            return HttpServerResponse.text("ok");
        }
      }),
    };
  }).pipe(
    Effect.provide(
      Layer.mergeAll(
        Bunny.Database.ConnectHttp,
        Bunny.Database.GetUsageHttp,
        Bunny.Database.GetStatisticsHttp,
      ),
    ),
  ),
) {}

import { execSync } from "node:child_process";
// An Effect Edge Script that queries a Bunny Database through `SQL.LibSQL`
// and `Drizzle.LibSQL`, imported plainly: the bundle resolves
// `@libsql/client` to its web build. It also imports a Node built-in the
// runtime refuses, which the bundle stubs.
import * as Bunny from "@alchemy.run/bunny";
import * as Drizzle from "@alchemy.run/drizzle/LibSQL";
import * as SQL from "@alchemy.run/sql/SQLite";
import { eq } from "drizzle-orm";
import { integer, sqliteTable, text } from "drizzle-orm/sqlite-core";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import { HttpServerRequest } from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";

/** One migration creates `notes`; the path is relative to where the deploy runs. */
export const Db = Bunny.Database.Database("EdgeScriptDb", {
  migrations: "test/Bunny/Database/fixtures/migrations",
});

const notes = sqliteTable("notes", {
  id: integer("id").primaryKey(),
  body: text("body").notNull(),
});

// The script is served through a pull zone: nothing it answers is cached.
const headers = { "cache-control": "no-store" };

export default class DatabaseEdgeScript extends Bunny.Scripting.EdgeScript<DatabaseEdgeScript>()(
  "BunnyDatabaseEdgeScript",
  { main: import.meta.url },
  Effect.gen(function* () {
    const db = yield* Db;
    const conn = yield* Bunny.Database.Connect(db);
    const sql = yield* SQL.LibSQL(conn);
    const drizzle = yield* Drizzle.LibSQL(conn);

    const respond = <A, E>(effect: Effect.Effect<A, E>) =>
      effect.pipe(
        Effect.flatMap((result) => HttpServerResponse.json({ ok: true, result }, { headers })),
        Effect.catchCause((cause) =>
          HttpServerResponse.json({ ok: false, error: Cause.pretty(cause) }, { headers }),
        ),
      );

    return {
      fetch: Effect.gen(function* () {
        const request = yield* HttpServerRequest;
        const url = new URL(request.url, "http://script");
        const body = url.searchParams.get("body") ?? "from-script";
        switch (url.pathname) {
          case "/sql":
            return yield* respond(
              Effect.gen(function* () {
                yield* sql`INSERT INTO notes (body) VALUES (${body})`;
                const rows = yield* sql<{
                  n: number;
                }>`SELECT count(*) AS n FROM notes WHERE body = ${body}`;
                return { count: rows[0]?.n };
              }),
            );
          case "/drizzle":
            return yield* respond(
              Effect.gen(function* () {
                yield* drizzle.insert(notes).values({ body });
                const rows = yield* drizzle.select().from(notes).where(eq(notes.body, body));
                return { bodies: rows.map((row) => row.body) };
              }),
            );
          case "/refused":
            // The stub of a refused built-in fails when called, not on import.
            return yield* respond(Effect.sync(() => String(execSync("true"))));
          default:
            return HttpServerResponse.text("ok", { headers });
        }
      }).pipe(Effect.orDie),
    };
  }).pipe(Effect.provide(Bunny.Database.ConnectHttp)),
) {}

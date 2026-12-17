import * as Workerd from "@alchemy.run/workerd";
import * as Effect from "effect/Effect";
import { HttpServerRequest } from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Layer from "effect/Layer";
import { Pool } from "./pool.ts";

/**
 * What the suite reads the database through: workerd has no API to reach a
 * D1 database from outside, so the Worker that binds it reports its tables,
 * its migration history and its rows.
 */
export const routes = (database: Effect.Effect<Workerd.D1.Database, never, Workerd.Providers>) =>
  Effect.gen(function* () {
    const db = yield* Workerd.D1.QueryDatabase(yield* database);
    const names = (sql: string) =>
      db
        .prepare(sql)
        .all<{ name: string }>()
        .pipe(Effect.map((result) => result.results.map((row) => row.name)));

    return {
      fetch: Effect.gen(function* () {
        const request = yield* HttpServerRequest;
        const url = new URL(request.url, "http://catalog");
        switch (url.pathname) {
          case "/tables":
            return yield* HttpServerResponse.json(
              yield* names(
                "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE '\\_%' ESCAPE '\\' AND name NOT LIKE 'sqlite%' ORDER BY name",
              ),
            );
          case "/history":
            return yield* HttpServerResponse.json(
              yield* names("SELECT name FROM __alchemy_migrations ORDER BY name"),
            );
          case "/add":
            yield* db.prepare("INSERT INTO items (name) VALUES (?)").bind("first").run();
            return HttpServerResponse.text("added");
          case "/items": {
            const row = yield* db.prepare("SELECT count(*) AS n FROM items").first<{ n: number }>();
            return yield* HttpServerResponse.json({ items: row?.n ?? 0 });
          }
          default:
            return HttpServerResponse.text("ok");
        }
      }).pipe(
        Effect.catch((error) =>
          HttpServerResponse.json({ error: String(error) }, { status: 500 }).pipe(Effect.orDie),
        ),
      ),
    };
  }).pipe(Effect.provide(Layer.mergeAll(Pool, Workerd.D1.QueryDatabaseBinding)));

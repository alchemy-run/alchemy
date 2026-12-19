// An Effect Edge Script that reads and writes a Bunny Database.
import * as Bunny from "@alchemy.run/bunny";
import { createClient, type InStatement } from "@libsql/client";
import * as Effect from "effect/Effect";
import { HttpServerRequest } from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Redacted from "effect/Redacted";

// Pending `.sql` files are applied on every deploy; the path is relative to
// where the deploy runs.
export const Db = Bunny.Database.Database("Db", { migrations: "./migrations" });

// The script is served through a pull zone: nothing it answers is cached.
const headers = { "cache-control": "no-store" };

export default class Api extends Bunny.Scripting.EdgeScript<Api>()(
  "Api",
  { main: import.meta.url },
  Effect.gen(function* () {
    // Construction: mints a token for this script and binds it as a secret.
    const database = yield* Db;
    const conn = yield* Bunny.Database.Connect(database);

    /** Run one statement over libSQL's HTTP protocol. */
    const execute = (statement: InStatement) =>
      Effect.gen(function* () {
        const url = yield* conn.url;
        const authToken = yield* conn.authToken;
        const client = createClient({ url, authToken: Redacted.value(authToken) });
        return yield* Effect.promise(() => client.execute(statement)).pipe(
          Effect.ensuring(Effect.sync(() => client.close())),
        );
      });

    return {
      fetch: Effect.gen(function* () {
        const request = yield* HttpServerRequest;
        const { pathname } = new URL(request.url, "http://script");
        if (pathname !== "/notes") {
          return HttpServerResponse.text("POST or GET /notes", { headers });
        }

        if (request.method === "POST") {
          const body = yield* request.text;
          const inserted = yield* execute({
            sql: "INSERT INTO notes (body) VALUES (?) RETURNING id, body",
            args: [body],
          });
          return yield* HttpServerResponse.json(inserted.rows[0], { status: 201, headers });
        }

        const notes = yield* execute("SELECT id, body FROM notes ORDER BY id");
        return yield* HttpServerResponse.json(notes.rows, { headers });
      }).pipe(Effect.orDie),
    };
  }).pipe(Effect.provide(Bunny.Database.ConnectHttp)),
) {}

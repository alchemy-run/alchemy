import * as Cloudflare from "@alchemy.run/cloudflare";
import * as MotherDuck from "@alchemy.run/motherduck";
import * as Effect from "effect/Effect";
import { HttpServerRequest } from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Layer from "effect/Layer";
import { BindingDb, ReaderToken, WriterToken } from "./resources.ts";

export default class MotherDuckWorker extends Cloudflare.Worker<MotherDuckWorker>()(
  "MotherDuckWorker",
  { main: import.meta.url },
  Effect.gen(function* () {
    const reader = yield* MotherDuck.Query(BindingDb, ReaderToken);
    const writer = yield* MotherDuck.QueryReadWrite(BindingDb, WriterToken);

    return {
      fetch: Effect.gen(function* () {
        const request = yield* HttpServerRequest;
        const url = new URL(request.url, "http://worker");

        if (url.pathname === "/read") {
          const result = yield* reader.query("SELECT id, body FROM notes ORDER BY id");
          return yield* HttpServerResponse.json({ rows: MotherDuck.queryRows(result) });
        }

        if (url.pathname === "/read-refuses-write") {
          const tag = yield* reader.query("INSERT INTO notes VALUES (99, 'refused')").pipe(
            Effect.as("written"),
            Effect.catchTag("QueryNotReadOnly", (error) => Effect.succeed(error._tag)),
          );
          return yield* HttpServerResponse.json({ tag });
        }

        if (url.pathname === "/read-fails") {
          const failure = yield* reader.query("SELECT * FROM missing_table").pipe(
            Effect.as({ tag: "ok", message: "" }),
            Effect.catchTag("QueryFailed", (error) =>
              Effect.succeed({ tag: error._tag, message: error.message }),
            ),
          );
          return yield* HttpServerResponse.json(failure);
        }

        if (url.pathname === "/write") {
          // The server takes no parameters, so only a number reaches the SQL.
          const id = Math.trunc(Number(url.searchParams.get("id")));
          if (!Number.isSafeInteger(id)) return HttpServerResponse.text("bad id", { status: 400 });
          yield* writer.execute(
            `BEGIN; INSERT OR REPLACE INTO notes VALUES (${id}, 'from-worker'); COMMIT`,
          );
          const result = yield* writer.query(`SELECT id, body FROM notes WHERE id = ${id}`);
          return yield* HttpServerResponse.json({ rows: MotherDuck.queryRows(result) });
        }

        return HttpServerResponse.text("ok");
      }).pipe(Effect.orDie),
    };
  }).pipe(Effect.provide(Layer.mergeAll(MotherDuck.QueryHttp, MotherDuck.QueryReadWriteHttp))),
) {}

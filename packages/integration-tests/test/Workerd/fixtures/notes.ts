import * as Workerd from "@alchemy.run/workerd";
import * as Effect from "effect/Effect";
import { HttpServerRequest } from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";

/** Notes in the instance's own SQLite, created by a committed migration. */
export default class Notes extends Workerd.DurableObject<Notes>()(
  "Notes",
  Effect.gen(function* () {
    const state = yield* Workerd.DurableObjectState;
    // Relative to where the deploy runs: the files are captured into the
    // Worker's bundle then, and found there by this same path.
    const migrations = yield* Workerd.SqlMigrations("test/Workerd/fixtures/migrations");

    return Effect.gen(function* () {
      yield* migrations.apply().pipe(Effect.orDie);

      return {
        add: (text: string) =>
          state.storage.sql.exec("INSERT INTO notes (text) VALUES (?)", text).pipe(Effect.asVoid),
        list: () =>
          state.storage.sql.exec<{ text: string }>("SELECT text FROM notes ORDER BY id").pipe(
            Effect.flatMap((cursor) => cursor.toArray()),
            Effect.map((rows) => rows.map((row) => row.text)),
          ),
        // A WebSocket the instance holds: it answers each message.
        fetch: Effect.gen(function* () {
          const request = yield* HttpServerRequest;
          if (request.headers.upgrade !== "websocket") {
            return HttpServerResponse.text("expected a WebSocket", { status: 426 });
          }
          const [response, socket] = yield* Workerd.upgrade();
          yield* socket.send("welcome");
          return response;
        }),
        webSocketMessage: (socket: Workerd.WebSocket, message: string | ArrayBuffer) =>
          socket.send(`echo ${String(message)}`),
      };
    });
  }),
) {}

import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import { Surreal, Table } from "surrealdb";
import { NotesUser } from "./Db.ts";

class SurrealError extends Data.TaggedError("SurrealError")<{ readonly cause: unknown }> {}

const attempt = <A>(run: () => Promise<A>) =>
  Effect.tryPromise({ try: run, catch: (cause) => new SurrealError({ cause }) });

const NewNote = Schema.Struct({ body: Schema.String });

export default class Api extends Cloudflare.Worker<Api>()(
  "Api",
  { main: import.meta.url },
  Effect.gen(function* () {
    // Each line binds one value to the Worker; the password becomes a secret.
    const user = yield* NotesUser;
    const endpoint = yield* user.httpEndpoint;
    const namespace = yield* user.namespace;
    const database = yield* user.database;
    const username = yield* user.name;
    const password = yield* user.password;

    const connect = Effect.gen(function* () {
      const url = yield* endpoint;
      const scope = { namespace: yield* namespace, database: yield* database };
      const login = { username: yield* username, password: Redacted.value(yield* password) };
      return yield* Effect.acquireRelease(
        attempt(async () => {
          const db = new Surreal();
          await db.connect(url, { ...scope, authentication: { ...scope, ...login } });
          return db;
        }),
        (db) => attempt(() => db.close()).pipe(Effect.ignore),
      );
    });

    return {
      fetch: Effect.gen(function* () {
        const request = yield* HttpServerRequest.HttpServerRequest;
        const db = yield* connect;
        if (request.method === "POST") {
          const note = yield* HttpServerRequest.schemaBodyJson(NewNote);
          yield* attempt(() => db.create(new Table("note")).content(note));
        }
        const notes = yield* attempt(() => db.select(new Table("note")));
        return yield* HttpServerResponse.json({ notes });
      }).pipe(Effect.scoped, Effect.orDie),
    };
  }),
) {}

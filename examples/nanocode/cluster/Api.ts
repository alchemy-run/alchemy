import * as Docker from "@alchemy.run/docker";
import * as Cluster from "@alchemy.run/effect-cluster";
import * as Effect from "effect/Effect";
import { HttpServerRequest } from "effect/http/HttpServerRequest";
import * as Response from "effect/http/HttpServerResponse";
import sessions, { database, Notes } from "./Sessions.ts";

export default class Api extends Docker.Service<Api>()(
  "NotesApi",
  Effect.gen(function* () {
    const db = yield* Cluster.Database.Database;
    return {
      main: import.meta.url,
      port: 3000,
      ports: [{ external: 8080, internal: 3000 }],
      networks: db.network?.kind === "docker" ? [{ name: db.network.name }] : [],
    };
  }).pipe(Effect.provide(database)),
  Effect.gen(function* () {
    const notes = yield* Notes;
    return {
      fetch: Effect.gen(function* () {
        const request = yield* HttpServerRequest;
        const key = /^\/notes\/([a-z0-9-]+)$/.exec(
          new URL(request.url, "http://notes").pathname,
        )?.[1];
        if (!key) return Response.empty({ status: 404 });
        const session = notes.get(key);
        if (request.method === "GET") return yield* Response.json(yield* session.history());
        if (request.method !== "POST") return Response.empty({ status: 405 });
        return yield* Response.json(
          yield* session.prompt(yield* request.text, {
            requestId: request.headers["idempotency-key"],
          }),
        );
      }).pipe(Effect.orDie),
    };
  }).pipe(Effect.provide(sessions)),
) {}

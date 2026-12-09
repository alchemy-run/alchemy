import * as Workerd from "@alchemy.run/workerd";
import * as Effect from "effect/Effect";
import { HttpServerRequest } from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import { Default } from "./cluster.ts";
import Room from "./room.ts";

/**
 * - `POST /rooms/<room>?author=<name>` with the message as the body
 * - `GET /rooms/<room>` for the room's history
 */
export default class Api extends Workerd.Worker<Api>()(
  "Api",
  { main: import.meta.url },
  Effect.gen(function* () {
    const rooms = yield* Room;

    return {
      fetch: Effect.gen(function* () {
        const request = yield* HttpServerRequest;
        const url = new URL(request.url, "http://api");
        const [, resource, name] = url.pathname.split("/");
        if (resource !== "rooms" || !name) {
          return HttpServerResponse.text("Not found", { status: 404 });
        }
        const room = rooms.getByName(name);
        if (request.method === "POST") {
          yield* room.post(url.searchParams.get("author") ?? "anonymous", yield* request.text);
        }
        return yield* HttpServerResponse.json(yield* room.history());
      }).pipe(Effect.orDie),
    };
  }).pipe(Effect.provide(Default)),
) {}

import * as Effect from "effect/Effect";
import { HttpServerRequest } from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import { Backend, Refused } from "./backend.ts";
import Notes from "./notes.ts";
import { Default } from "./pool.ts";

/**
 * The Backend Worker: its methods, a Durable Object class it hosts, and a
 * `fetch` that answers plain requests and upgrades WebSockets.
 */
export default Backend.make(
  { main: import.meta.url },
  Effect.gen(function* () {
    const notes = yield* Notes;

    return {
      greet: (name: string) => Effect.succeed(`hello ${name}`),
      refuse: (reason: string) => Effect.fail(new Refused({ reason })),
      addNote: (book: string, text: string) =>
        Effect.gen(function* () {
          const instance = notes.getByName(book);
          yield* instance.add(text);
          return yield* instance.list();
        }).pipe(Effect.orDie),
      fetch: Effect.gen(function* () {
        const request = yield* HttpServerRequest;
        const url = new URL(request.url, "http://backend");
        const [, route, name = "default"] = url.pathname.split("/");
        if (route === "socket") return yield* notes.getByName(name).fetch(request);
        return HttpServerResponse.text(`backend saw ${url.pathname}`);
      }).pipe(Effect.orDie),
    };
  }).pipe(Effect.provide(Default)),
);

import * as Convex from "@alchemy.run/convex/Server";
import * as Effect from "effect/Effect";
import * as HttpApiBuilder from "effect/http-api/HttpApiBuilder";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Layer from "effect/Layer";
import { Api } from "./api.ts";
import { SearchNotes } from "./extras.ts";

const NotesLive = HttpApiBuilder.group(Api, "notes", (handlers) =>
  handlers.handle("search", ({ query }) =>
    Convex.run(SearchNotes, { text: query.text }).pipe(Effect.orDie),
  ),
);

export const ApiLive = Layer.mergeAll(
  HttpApiBuilder.layer(Api).pipe(Layer.provide(NotesLive)),
  HttpRouter.add("GET", "/health", HttpServerResponse.text("ok")),
);

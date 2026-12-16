// `http.ts` of the app: routes for Effect's `HttpRouter`. A handler runs as a
// Convex HTTP action, so it reads and writes through declared functions.
import * as Convex from "@alchemy.run/convex/Server";
import * as Effect from "effect/Effect";
import * as HttpRouter from "effect/http/HttpRouter";
import { HttpServerRequest } from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import { AddMessage, ListMessages } from "./messages.ts";

const Body = Schema.Struct({ body: Schema.String });

const Routes = Layer.mergeAll(
  HttpRouter.add(
    "GET",
    "/channels/:channel/messages",
    Effect.gen(function* () {
      const { channel = "" } = yield* HttpRouter.params;
      const messages = yield* Convex.run(ListMessages, { channel });
      return yield* HttpServerResponse.json(messages.map((message) => message.body));
    }),
  ),
  HttpRouter.add(
    "POST",
    "/channels/:channel/messages",
    Effect.gen(function* () {
      const { channel = "" } = yield* HttpRouter.params;
      const request = yield* HttpServerRequest;
      const { body } = yield* Schema.decodeUnknownEffect(Body)(yield* request.json);
      const id = yield* Convex.run(AddMessage, { channel, body });
      return yield* HttpServerResponse.json({ id }, { status: 201 });
    }),
  ),
);

export class AppHttp extends Convex.HttpModule<AppHttp>()({ main: import.meta.url }, Routes) {}

import * as Lambda from "@alchemy.run/aws/Lambda";
import * as Effect from "effect/Effect";
import * as HttpRouter from "effect/http/HttpRouter";
import { HttpServerRequest } from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Layer from "effect/Layer";
import path from "pathe";

const main = path.resolve(import.meta.dirname, "cors-handler.ts");

/** The only origin the router's CORS middleware allows. */
export const allowedOrigin = "https://app.example.com";

const Routes = Layer.mergeAll(
  HttpRouter.add("GET", "/hello", HttpServerResponse.text("hello")),
  HttpRouter.add(
    "POST",
    "/echo",
    Effect.gen(function* () {
      const request = yield* HttpServerRequest;
      return yield* HttpServerResponse.json({ body: yield* request.text });
    }),
  ),
  HttpRouter.add("GET", "/boom", Effect.die(new Error("boom"))),
).pipe(Layer.provide(HttpRouter.cors({ allowedOrigins: [allowedOrigin], credentials: true })));

/**
 * Lambda serving an `HttpRouter` behind `HttpRouter.cors` from its Function
 * URL. The middleware answers the preflight itself and adds its headers to
 * every other response through a pre-response handler (#4079).
 */
export class CorsFunction extends Lambda.Function<CorsFunction>()("CorsFunction") {}

export const CorsFunctionLive = CorsFunction.make(
  { main, functionUrl: true },
  Effect.gen(function* () {
    return { fetch: yield* HttpRouter.toHttpEffect(Routes) };
  }),
);

export default CorsFunctionLive;

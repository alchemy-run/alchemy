import * as Fly from "@alchemy.run/fly";
import * as Effect from "effect/Effect";
import { HttpServerRequest } from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";

/**
 * HTTP Sprite that echoes selected `process.env` values as JSON so tests can
 * verify shell-safe single-quoting, `PORT` precedence, and env/port updates.
 */
export default class EnvBox extends Fly.Sprite<EnvBox>()(
  "EnvBox",
  {
    main: import.meta.url,
    urlAuth: "public",
    port: 3000,
  },
  Effect.gen(function* () {
    return {
      fetch: Effect.gen(function* () {
        const request = yield* HttpServerRequest;
        const url = new URL(request.url, "http://sprite");
        if (url.pathname === "/env") {
          return yield* HttpServerResponse.json({
            DOLLAR: process.env.DOLLAR ?? null,
            CMD: process.env.CMD ?? null,
            QUOTE: process.env.QUOTE ?? null,
            MULTI: process.env.MULTI ?? null,
            PORT: process.env.PORT ?? null,
            EXTRA: process.env.EXTRA ?? null,
          });
        }
        return yield* HttpServerResponse.json({ ok: true });
      }),
    };
  }),
) {}

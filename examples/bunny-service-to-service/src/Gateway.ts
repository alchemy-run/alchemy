// The front door: an Effect Edge Script that calls another Edge Script.
import * as Bunny from "@alchemy.run/bunny";
import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import { HttpServerRequest } from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Redacted from "effect/Redacted";
import Quotes from "./Quotes.ts";
import { QuotesToken, TOKEN_HEADER } from "./resources.ts";

// The script is served through a pull zone: nothing it answers is cached.
const headers = { "cache-control": "no-store" };

/**
 * `GET /quote?n=` forwards to {@link Quotes} and relays its answer.
 *
 * Yielding `Quotes` in Construction makes the gateway deploy after it, and
 * yielding its `url` and the token's `text` stores both on the gateway: the
 * URL as a variable, the secret as a secret.
 */
export default class Gateway extends Bunny.Scripting.EdgeScript<Gateway>()(
  "Gateway",
  { main: import.meta.url },
  Effect.gen(function* () {
    const quotes = yield* Quotes;
    const quotesUrl = yield* quotes.url.as<string>();
    const token = yield* QuotesToken;
    const secret = yield* token.text;
    const http = yield* HttpClient.HttpClient;

    return {
      fetch: Effect.gen(function* () {
        const request = yield* HttpServerRequest;
        const url = new URL(request.url, "http://script");
        if (url.pathname !== "/quote") {
          return HttpServerResponse.text("GET /quote?n=<index>", { headers });
        }
        const base = yield* quotesUrl;
        const value = yield* secret;
        const response = yield* http.execute(
          HttpClientRequest.get(`${base}/quote${url.search}`).pipe(
            HttpClientRequest.setHeader(TOKEN_HEADER, Redacted.value(value)),
          ),
        );
        return HttpServerResponse.text(yield* response.text, {
          status: response.status,
          contentType: "application/json",
          headers,
        });
      }).pipe(
        // Treat an unreachable backend as a 502, not a crash.
        Effect.catch(() =>
          HttpServerResponse.json({ error: "quotes unreachable" }, { status: 502, headers }),
        ),
      ),
    };
  }).pipe(Effect.provide(FetchHttpClient.layer)),
) {}

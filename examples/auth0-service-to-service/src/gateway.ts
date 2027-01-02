import * as Auth0 from "@alchemy.run/auth0";
import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Effect from "effect/Effect";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import { HttpServerRequest } from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import { QuotesApi, READ_QUOTES } from "./api.ts";
import Quotes from "./quotes.ts";

/**
 * The calling service. `GET /quote` asks the {@link Quotes} Worker for a
 * quote, with its own Auth0 identity.
 *
 * `Auth0.GetAccessToken(QuotesApi, { scopes })` gives the Gateway its own
 * Machine to Machine application and a client grant from it to the Quotes
 * API with `read:quotes`, and binds the application's credentials into the
 * Worker as secrets. At runtime it requests a client-credentials token on
 * the first call and reuses it until shortly before it expires.
 *
 * `Cloudflare.Workers.Fetch(Quotes)` is a service binding: the request
 * goes straight to the Quotes Worker, never over the public internet. The
 * token still travels with it, because Quotes authorizes the caller, not
 * the path.
 */
export default class Gateway extends Cloudflare.Worker<Gateway>()(
  "Gateway",
  { main: import.meta.url },
  Effect.gen(function* () {
    const getToken = yield* Auth0.GetAccessToken(QuotesApi, { scopes: [READ_QUOTES] });
    const quotes = yield* Cloudflare.Workers.Fetch(Quotes);

    return {
      fetch: Effect.gen(function* () {
        const request = yield* HttpServerRequest;
        const url = new URL(request.url, "http://gateway");
        if (request.method !== "GET" || url.pathname !== "/quote") {
          return HttpServerResponse.jsonUnsafe({ error: "not_found" }, { status: 404 });
        }

        const token = yield* getToken();
        const response = yield* quotes(
          HttpClientRequest.get("https://quotes/quote").pipe(
            HttpClientRequest.bearerToken(Redacted.value(token)),
          ),
        );
        // Pass the Quotes Worker's answer and status through.
        return HttpServerResponse.jsonUnsafe(
          { from: "quotes", status: response.status, body: yield* response.json },
          { status: response.status },
        );
      }).pipe(
        Effect.catchTag("TokenRequestFailed", (error) =>
          Effect.succeed(
            HttpServerResponse.jsonUnsafe(
              // Not the message: it can name the tenant.
              { error: "token_request_failed", status: error.status },
              { status: 502 },
            ),
          ),
        ),
        Effect.catch((error) =>
          Effect.succeed(
            HttpServerResponse.jsonUnsafe(
              { error: "upstream_failed", message: String(error) },
              { status: 502 },
            ),
          ),
        ),
      ),
    };
  }).pipe(
    Effect.provide(Layer.mergeAll(Auth0.GetAccessTokenHttp, Cloudflare.Workers.FetchBinding)),
  ),
) {}

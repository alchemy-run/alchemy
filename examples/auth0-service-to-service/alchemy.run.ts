import * as Auth0 from "@alchemy.run/auth0";
import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Alchemy from "alchemy";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { QuotesApi } from "./src/api.ts";
import Gateway from "./src/gateway.ts";
import Quotes from "./src/quotes.ts";

export default Alchemy.Stack(
  "Auth0ServiceToServiceExample",
  {
    providers: Layer.mergeAll(Cloudflare.providers(), Auth0.providers()),
    state: Alchemy.localState(),
  },
  Effect.gen(function* () {
    const api = yield* QuotesApi;
    const quotes = yield* Quotes;
    const gateway = yield* Gateway;

    return {
      audience: api.identifier,
      gatewayUrl: gateway.url.as<string>(),
      quotesUrl: quotes.url.as<string>(),
    };
  }),
);

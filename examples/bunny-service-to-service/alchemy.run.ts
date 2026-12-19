import * as Bunny from "@alchemy.run/bunny";
import * as Alchemy from "alchemy";
import * as Effect from "effect/Effect";
import Gateway from "./src/Gateway.ts";
import Quotes from "./src/Quotes.ts";

export default Alchemy.Stack(
  "BunnyServiceToServiceExample",
  { providers: Bunny.providers(), state: Alchemy.localState() },
  Effect.gen(function* () {
    const quotes = yield* Quotes;
    const gateway = yield* Gateway;

    return {
      url: gateway.url.as<string>(),
      quotesUrl: quotes.url.as<string>(),
      gatewayId: gateway.scriptId,
      quotesId: quotes.scriptId,
    };
  }),
);

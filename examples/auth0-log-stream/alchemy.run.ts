import * as Auth0 from "@alchemy.run/auth0";
import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Alchemy from "alchemy";
import * as Output from "alchemy/Output";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import LogReceiver from "./src/LogReceiver.ts";
import { WebhookToken } from "./src/WebhookToken.ts";

export default Alchemy.Stack(
  "Auth0LogStreamExample",
  {
    providers: Layer.mergeAll(Cloudflare.providers(), Auth0.providers()),
    state: Alchemy.localState(),
  },
  Effect.gen(function* () {
    const receiver = yield* LogReceiver;
    const token = yield* WebhookToken;

    // Failed logins and failed token requests, POSTed to the Worker in
    // batches with an `Authorization: Bearer <token>` header.
    const stream = yield* Auth0.LogStream("SecurityLogs", {
      sink: {
        type: "http",
        endpoint: Output.interpolate`${receiver.url}/logs`,
        authorization: token.text.pipe(
          Output.map((text) => Redacted.make(`Bearer ${Redacted.value(text)}`)),
        ),
        contentFormat: "JSONARRAY",
        contentType: "application/json",
      },
      filters: ["auth.login.fail", "auth.token_exchange.fail"],
    });

    return {
      url: receiver.url.as<string>(),
      logStreamId: stream.logStreamId,
      token: token.text,
    };
  }),
);

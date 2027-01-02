import * as Auth0 from "@alchemy.run/auth0";
import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Alchemy from "alchemy";
import * as Output from "alchemy/Output";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import Receiver from "./src/Receiver.ts";
import { WebhookToken } from "./src/WebhookToken.ts";

export default Alchemy.Stack(
  "Auth0EventStreamExample",
  {
    providers: Layer.mergeAll(Cloudflare.providers(), Auth0.providers()),
    state: Alchemy.localState(),
  },
  Effect.gen(function* () {
    const receiver = yield* Receiver;
    const token = yield* WebhookToken;

    // User lifecycle events, POSTed to the Worker with the bearer token.
    const stream = yield* Auth0.EventStream("UserEvents", {
      subscriptions: ["user.created", "user.updated", "user.deleted"],
      destination: {
        type: "webhook",
        endpoint: Output.interpolate`${receiver.url}/events`,
        authorization: { method: "bearer", token: token.text },
      },
    });

    return {
      url: receiver.url.as<string>(),
      eventStreamId: stream.eventStreamId,
      token: token.text,
    };
  }),
);

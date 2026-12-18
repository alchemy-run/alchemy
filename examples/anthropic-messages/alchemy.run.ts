// alchemy.run.ts
import * as Anthropic from "@alchemy.run/anthropic";
import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Alchemy from "alchemy";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import Api from "./src/Api.ts";

const providers = Layer.mergeAll(Anthropic.providers(), Cloudflare.providers());

export default Alchemy.Stack(
  "AnthropicMessagesExample",
  { providers, state: Cloudflare.state() },
  Effect.gen(function* () {
    const api = yield* Api;
    return { url: api.url.as<string>() };
  }),
);

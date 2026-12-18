// alchemy.run.ts
import * as Anthropic from "@alchemy.run/anthropic";
import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Alchemy from "alchemy";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { Notes, Sandbox, Writer } from "./src/Agent.ts";
import Api from "./src/Api.ts";

const providers = Layer.mergeAll(Anthropic.providers(), Cloudflare.providers());

export default Alchemy.Stack(
  "AnthropicAgentExample",
  { providers, state: Cloudflare.state() },
  Effect.gen(function* () {
    const agent = yield* Writer;
    const environment = yield* Sandbox;
    const notes = yield* Notes;
    const api = yield* Api;
    return {
      url: api.url.as<string>(),
      agentId: agent.agentId,
      environmentId: environment.environmentId,
      memoryStoreId: notes.memoryStoreId,
    };
  }),
);

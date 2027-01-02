/**
 * The sessions with Claude and GPT on Vertex AI, in a Worker, which signs in as the
 * service account Alchemy creates for it.
 */
import * as AIGCP from "@alchemy.run/ai/GCP";
import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { accounts, Answering, OnOpenCode, OnPi, serve } from "./Sessions.ts";

const ClaudeLive = AIGCP.AnthropicModel(Answering, { model: "claude-haiku-5-5" });
const GptLive = AIGCP.OpenAIModel(Answering, { model: "gpt-6-luna" });

export class PiVertex extends Cloudflare.DurableObject<PiVertex>()(
  "PiVertex",
  accounts.pipe(Effect.provide(OnPi.pipe(Layer.provide(ClaudeLive)))),
) {}

export class OpenCodeVertex extends Cloudflare.DurableObject<OpenCodeVertex>()(
  "OpenCodeVertex",
  accounts.pipe(Effect.provide(OnOpenCode.pipe(Layer.provide(ClaudeLive)))),
) {}

export class PiVertexGpt extends Cloudflare.DurableObject<PiVertexGpt>()(
  "PiVertexGpt",
  accounts.pipe(Effect.provide(OnPi.pipe(Layer.provide(GptLive)))),
) {}

export class OpenCodeVertexGpt extends Cloudflare.DurableObject<OpenCodeVertexGpt>()(
  "OpenCodeVertexGpt",
  accounts.pipe(Effect.provide(OnOpenCode.pipe(Layer.provide(GptLive)))),
) {}

export default class VertexSessions extends Cloudflare.Worker<VertexSessions>()(
  "VertexSessions",
  { main: import.meta.url },
  Effect.gen(function* () {
    return serve({
      "pi/claude": yield* PiVertex,
      "opencode/claude": yield* OpenCodeVertex,
      "pi/gpt": yield* PiVertexGpt,
      "opencode/gpt": yield* OpenCodeVertexGpt,
    });
  }),
) {}

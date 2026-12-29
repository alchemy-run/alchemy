/**
 * The sessions with models on Bedrock, in a Worker, which signs with the role
 * Alchemy creates for it. Claude is called through Anthropic's API
 * (`anthropic`) or Bedrock's own (`converse`), and GPT through OpenAI's (`openai`).
 */
import * as AIAWS from "@alchemy.run/ai/AWS";
import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { accounts, Answering, OnOpenCode, OnPi, serve } from "./Sessions.ts";

const model = "us.anthropic.claude-haiku-5-5";
const AnthropicLive = AIAWS.AnthropicModel(Answering, { model });
const ConverseLive = AIAWS.Model(Answering, { model });
const OpenAILive = AIAWS.OpenAIModel(Answering, {
  model: "us.openai.gpt-6-luna",
  parameters: { store: false },
});

export class PiAnthropic extends Cloudflare.DurableObject<PiAnthropic>()(
  "PiAnthropic",
  accounts.pipe(Effect.provide(OnPi.pipe(Layer.provide(AnthropicLive)))),
) {}

export class PiConverse extends Cloudflare.DurableObject<PiConverse>()(
  "PiConverse",
  accounts.pipe(Effect.provide(OnPi.pipe(Layer.provide(ConverseLive)))),
) {}

export class OpenCodeAnthropic extends Cloudflare.DurableObject<OpenCodeAnthropic>()(
  "OpenCodeAnthropic",
  accounts.pipe(Effect.provide(OnOpenCode.pipe(Layer.provide(AnthropicLive)))),
) {}

export class OpenCodeConverse extends Cloudflare.DurableObject<OpenCodeConverse>()(
  "OpenCodeConverse",
  accounts.pipe(Effect.provide(OnOpenCode.pipe(Layer.provide(ConverseLive)))),
) {}

export class PiOpenAI extends Cloudflare.DurableObject<PiOpenAI>()(
  "PiOpenAI",
  accounts.pipe(Effect.provide(OnPi.pipe(Layer.provide(OpenAILive)))),
) {}

export class OpenCodeOpenAI extends Cloudflare.DurableObject<OpenCodeOpenAI>()(
  "OpenCodeOpenAI",
  accounts.pipe(Effect.provide(OnOpenCode.pipe(Layer.provide(OpenAILive)))),
) {}

export default class BedrockSessions extends Cloudflare.Worker<BedrockSessions>()(
  "BedrockSessions",
  { main: import.meta.url },
  Effect.gen(function* () {
    return serve({
      "pi/anthropic": yield* PiAnthropic,
      "pi/converse": yield* PiConverse,
      "pi/openai": yield* PiOpenAI,
      "opencode/anthropic": yield* OpenCodeAnthropic,
      "opencode/converse": yield* OpenCodeConverse,
      "opencode/openai": yield* OpenCodeOpenAI,
    });
  }),
) {}

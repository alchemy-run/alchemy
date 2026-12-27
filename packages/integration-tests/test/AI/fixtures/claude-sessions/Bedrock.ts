/**
 * The sessions with Claude on Bedrock, in a Worker, which signs with the role
 * Alchemy creates for it. The model is called through Anthropic's API
 * (`anthropic`) or Bedrock's own (`converse`).
 */
import * as AIAWS from "@alchemy.run/ai/AWS";
import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { accounts, Claude, OnOpenCode, OnPi, serve } from "./Sessions.ts";

const model = "us.anthropic.claude-haiku-5-5";
const AnthropicLive = AIAWS.AnthropicModel(Claude, { model });
const ConverseLive = AIAWS.Model(Claude, { model });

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

export default class BedrockSessions extends Cloudflare.Worker<BedrockSessions>()(
  "BedrockSessions",
  { main: import.meta.url },
  Effect.gen(function* () {
    return serve({
      "pi/anthropic": yield* PiAnthropic,
      "pi/converse": yield* PiConverse,
      "opencode/anthropic": yield* OpenCodeAnthropic,
      "opencode/converse": yield* OpenCodeConverse,
    });
  }),
) {}

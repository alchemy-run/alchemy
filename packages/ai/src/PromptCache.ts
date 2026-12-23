/**
 * How a harness's prompt-cache breakpoints cross Effect AI. A harness decides
 * what to cache and for how long; Effect AI has no setting of its own for it,
 * so a breakpoint travels in the prompt's provider options.
 *
 * @module
 */
import type { Prompt } from "effect/ai";

/** How long a provider keeps what was cached. */
export type PromptCacheTtl = "5m" | "1h";

/**
 * Provider options that end a cached prefix at the message or part they are
 * put on. Written under each provider that takes explicit breakpoints
 * (Anthropic, and Claude on Amazon Bedrock); a provider reads only its own
 * name, so on any other model they say nothing.
 */
export const cacheBreakpoint = (ttl?: PromptCacheTtl): Prompt.ProviderOptions => {
  const lifetime: Record<string, string> = ttl === undefined ? {} : { ttl };
  return {
    anthropic: { cacheControl: { type: "ephemeral", ...lifetime } },
    bedrock: { cachePoint: { type: "default", ...lifetime } },
  };
};

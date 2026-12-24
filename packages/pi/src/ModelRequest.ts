import type { Message } from "@earendil-works/pi-ai";
import * as Context from "effect/Context";

/** One request Pi makes of a model. */
export interface ModelRequestInfo {
  /**
   * Pi's id for the conversation with providers. It is the same for every
   * request of a conversation, so a provider can keep its prompt cache by it.
   */
  readonly sessionId: string | undefined;
  /** The request as Pi has it, after every `beforeRequest` hook. */
  readonly messages: ReadonlyArray<Message>;
}

/**
 * The request a model is answering. A model's `LanguageModel` Layer or its
 * middleware reads it for what an Effect prompt has no place for, such as the
 * details of a tool's result. `undefined` outside a harness.
 *
 * **Example:** A cache key for OpenAI
 * ```typescript
 * const request = yield* Pi.ModelRequest;
 * return yield* OpenAiLanguageModel.withConfigOverride(call, {
 *   prompt_cache_key: request?.sessionId,
 * });
 * ```
 */
export const ModelRequest = Context.Reference<ModelRequestInfo | undefined>("Pi.ModelRequest", {
  defaultValue: () => undefined,
});

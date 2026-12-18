import type * as messages from "@distilled.cloud/anthropic/messages";
import * as Binding from "alchemy/Binding";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import type * as Effect from "effect/Effect";
import type { Body } from "./internal/Request.ts";

/** A token-count request: the same shape as a message, without `max_tokens`. */
export type CountMessageTokensRequest = Body<messages.CountMessageTokensRequest>;

/**
 * Count the input tokens a message would use, without sending it: check a
 * prompt against a model's context window, or estimate a request's cost
 * before you make it.
 *
 * The count covers the system prompt, tools, images and documents. It is
 * free, and has its own rate limit.
 *
 * The host calls the API with the deploying stack's API key, bound into it
 * as a secret: Claude API keys have no scopes and cannot be created through
 * the API, so there is no narrower credential to give it.
 *
 * ### Counting tokens
 * **Example:** Reject a prompt that is too long
 * ```typescript
 * export default class Api extends Cloudflare.Worker<Api>()(
 *   "Api",
 *   { main: import.meta.url },
 *   Effect.gen(function* () {
 *     const countTokens = yield* Anthropic.CountMessageTokens();
 *     return {
 *       fetch: Effect.gen(function* () {
 *         const request = yield* HttpServerRequest;
 *         const document = yield* request.text;
 *         const { input_tokens } = yield* countTokens({
 *           model: "claude-haiku-4-5",
 *           system: "Summarize the document.",
 *           messages: [{ role: "user", content: document }],
 *         });
 *         if (input_tokens > 150_000) {
 *           return HttpServerResponse.text("Document too long", { status: 413 });
 *         }
 *         return yield* HttpServerResponse.json({ input_tokens });
 *       }).pipe(Effect.orDie),
 *     };
 *   }).pipe(Effect.provide(Anthropic.CountMessageTokensHttp)),
 * ) {}
 * ```
 *
 * @binding
 * @product Messages
 */
export interface CountMessageTokens extends Binding.Service<
  CountMessageTokens,
  "Anthropic.CountMessageTokens",
  () => Effect.Effect<
    (
      request: CountMessageTokensRequest,
    ) => Effect.Effect<
      messages.CountMessageTokensResponse,
      messages.CountMessageTokensError,
      RuntimeContext
    >
  >
> {}

export const CountMessageTokens = Binding.Service<CountMessageTokens>(
  "Anthropic.CountMessageTokens",
);

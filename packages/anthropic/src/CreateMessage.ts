import type * as messages from "@distilled.cloud/anthropic/messages";
import * as Binding from "alchemy/Binding";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import type * as Effect from "effect/Effect";

/** A Messages API request. Streaming is not supported: `stream` is always off. */
export type CreateMessageRequest = Omit<
  messages.CreateMessageRequest,
  "stream" | "anthropicVersion" | "anthropicWorkspaceId" | "anthropicUserProfileId"
>;

/**
 * Call the Messages API from your own code: one request to a Claude model,
 * one response, with no agent, container or session around it.
 *
 * The request and response are the API's own shapes, passed through
 * unchanged. For streaming, tools as Effect services, or a model you can
 * swap for another provider's, use `@alchemy.run/ai/Anthropic` instead.
 *
 * The host calls the API with the deploying stack's API key, bound into it
 * as a secret: Claude API keys have no scopes and cannot be created through
 * the API, so there is no narrower credential to give it.
 *
 * ### Sending a message
 * **Example:** Classify a support ticket on a Worker
 * ```typescript
 * export default class Api extends Cloudflare.Worker<Api>()(
 *   "Api",
 *   { main: import.meta.url },
 *   Effect.gen(function* () {
 *     const createMessage = yield* Anthropic.CreateMessage();
 *     return {
 *       fetch: Effect.gen(function* () {
 *         const request = yield* HttpServerRequest;
 *         const ticket = yield* request.text;
 *         const message = yield* createMessage({
 *           model: "claude-haiku-5-5",
 *           max_tokens: 16,
 *           system: "Answer with one word: bug, feature or question.",
 *           messages: [{ role: "user", content: ticket }],
 *         });
 *         return yield* HttpServerResponse.json(message.content);
 *       }).pipe(Effect.orDie),
 *     };
 *   }).pipe(Effect.provide(Anthropic.CreateMessageHttp)),
 * ) {}
 * ```
 *
 * @binding
 * @product Messages
 */
export interface CreateMessage extends Binding.Service<
  CreateMessage,
  "Anthropic.CreateMessage",
  () => Effect.Effect<
    (
      request: CreateMessageRequest,
    ) => Effect.Effect<messages.Message, messages.CreateMessageError, RuntimeContext>
  >
> {}

export const CreateMessage = Binding.Service<CreateMessage>("Anthropic.CreateMessage");

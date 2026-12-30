import * as Binding from "alchemy/Binding";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import * as Data from "effect/Data";
import type * as Effect from "effect/Effect";
import type * as Stream from "effect/Stream";
import type { Account } from "./Account.ts";

/** A request to Anthropic's Messages API, as an Anthropic client writes it. */
export interface AnthropicCreateMessageRequest {
  /**
   * The request's JSON. `model` is the name of a deployment on the account,
   * and `stream: true` has the answer arrive as server-sent events.
   */
  readonly body: string;
  /** Anthropic's own headers, e.g. `anthropic-beta`. */
  readonly headers?: Readonly<Record<string, string>>;
}

/** The HTTP response, whatever its status: an error's body is JSON, from Anthropic or Azure. */
export interface AnthropicCreateMessageResponse {
  readonly status: number;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: Stream.Stream<Uint8Array, AnthropicCreateMessageError>;
}

/** The account could not be reached, or its response broke off. */
export class AnthropicCreateMessageError extends Data.TaggedError("AnthropicCreateMessageError")<{
  readonly message: string;
}> {}

/**
 * Runtime binding for Anthropic's Messages API on a Microsoft Foundry
 * account: Claude, called with the requests and responses of Anthropic's own
 * API, and with the host's identity instead of an API key.
 *
 * Any client written for Anthropic's API can sit on top.
 * `AIAzure.AnthropicModel` in `@alchemy.run/ai/Azure` is Effect AI's. For
 * OpenAI's models, use {@link OpenAICreateChatCompletion}.
 *
 * Binding assigns a custom role (`AzureAIProvidersInvokeRole`, one per stack)
 * with exactly the data action `AIServices/providers/action`, on the account
 * only. On a host with a managed identity the role goes to that identity; any
 * other host (a Cloudflare Worker, an AWS Lambda) gets an Entra service
 * principal (see `AzureBindings`). A new role takes Azure a few minutes to
 * apply, and calls answer 401 until it does.
 *
 * Nothing is tried again: a rate limit is a response with status 429.
 * Provide {@link AnthropicCreateMessageHttp}.
 *
 * ### Creating a Message
 * **Example:** Ask Claude a question
 * ```typescript
 * // init
 * const createMessage = yield* Azure.CognitiveServices.AnthropicCreateMessage(account);
 *
 * // runtime
 * const response = yield* createMessage({
 *   body: JSON.stringify({
 *     model: "claude-haiku-5-5", // the deployment's name
 *     max_tokens: 1024,
 *     messages: [{ role: "user", content: "Say hello." }],
 *   }),
 * });
 * const json = yield* response.body.pipe(Stream.decodeText(), Stream.mkString);
 * ```
 *
 * **Example:** Stream the answer to the caller
 * ```typescript
 * const response = yield* createMessage({
 *   body: JSON.stringify({
 *     model: "claude-haiku-5-5",
 *     max_tokens: 1024,
 *     stream: true,
 *     messages: [{ role: "user", content: "Write a haiku." }],
 *   }),
 * });
 * return HttpServerResponse.stream(response.body, {
 *   status: response.status,
 *   contentType: "text/event-stream",
 * });
 * ```
 *
 * @binding
 * @category CognitiveServices
 */
export interface AnthropicCreateMessage extends Binding.Service<
  AnthropicCreateMessage,
  "Azure.CognitiveServices.AnthropicCreateMessage",
  (
    account: Account,
  ) => Effect.Effect<
    (
      request: AnthropicCreateMessageRequest,
    ) => Effect.Effect<AnthropicCreateMessageResponse, AnthropicCreateMessageError, RuntimeContext>
  >
> {}

export const AnthropicCreateMessage = Binding.Service<AnthropicCreateMessage>(
  "Azure.CognitiveServices.AnthropicCreateMessage",
);

import * as Binding from "alchemy/Binding";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import * as Data from "effect/Data";
import type * as Effect from "effect/Effect";
import type * as Stream from "effect/Stream";
import type { Account } from "./Account.ts";

/** A request to OpenAI's Responses API, as an OpenAI client writes it. */
export interface OpenAICreateResponseRequest {
  /**
   * The request's JSON. `model` is the name of a deployment on the account,
   * and `stream: true` has the answer arrive as server-sent events.
   */
  readonly body: string;
  /** Headers to send beside the host's token. */
  readonly headers?: Readonly<Record<string, string>>;
}

/** The HTTP response, whatever its status: an error's body is OpenAI's error JSON. */
export interface OpenAICreateResponseResponse {
  readonly status: number;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: Stream.Stream<Uint8Array, OpenAICreateResponseError>;
}

/** The account could not be reached, or its response broke off. */
export class OpenAICreateResponseError extends Data.TaggedError("OpenAICreateResponseError")<{
  readonly message: string;
}> {}

/**
 * Runtime binding for OpenAI's Responses API on an Azure AI services account
 * (`POST /openai/v1/responses`): OpenAI's models, called with the requests
 * and responses of OpenAI's own API, and with the host's identity instead of
 * an API key.
 *
 * Any client written for OpenAI's Responses API can sit on top.
 * `AIAzure.OpenAIModel` in `@alchemy.run/ai/Azure` is Effect AI's. For the
 * Chat Completions API, use {@link OpenAICreateChatCompletion}, and for
 * Claude, {@link AnthropicCreateMessage}.
 *
 * Binding assigns a custom role (`AzureOpenAIResponseWriteRole`, one per
 * stack) with exactly the data action `OpenAI/responses/write`, on the account
 * only. A new role takes Azure a few minutes to apply, and calls answer 401
 * until it does.
 *
 * Azure stores each response for 30 days unless the request says
 * `store: false`. Nothing is tried again: a rate limit is a response with
 * status 429. Provide {@link OpenAICreateResponseHttp}.
 *
 * ### Creating a Response
 * **Example:** Ask a GPT model a question
 * ```typescript
 * // init
 * const createResponse = yield* Azure.CognitiveServices.OpenAICreateResponse(account);
 *
 * // runtime
 * const response = yield* createResponse({
 *   body: JSON.stringify({
 *     model: "chat", // the deployment's name
 *     input: "Say hello.",
 *     store: false,
 *   }),
 * });
 * const json = yield* response.body.pipe(Stream.decodeText(), Stream.mkString);
 * ```
 *
 * **Example:** Stream the answer to the caller
 * ```typescript
 * const response = yield* createResponse({
 *   body: JSON.stringify({ model: "chat", input: "Write a haiku.", stream: true }),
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
export interface OpenAICreateResponse extends Binding.Service<
  OpenAICreateResponse,
  "Azure.CognitiveServices.OpenAICreateResponse",
  (
    account: Account,
  ) => Effect.Effect<
    (
      request: OpenAICreateResponseRequest,
    ) => Effect.Effect<OpenAICreateResponseResponse, OpenAICreateResponseError, RuntimeContext>
  >
> {}

export const OpenAICreateResponse = Binding.Service<OpenAICreateResponse>(
  "Azure.CognitiveServices.OpenAICreateResponse",
);

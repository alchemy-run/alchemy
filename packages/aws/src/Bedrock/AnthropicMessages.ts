import * as Binding from "alchemy/Binding";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import type { ConfigError } from "effect/Config";
import * as Data from "effect/Data";
import type * as Effect from "effect/Effect";
import type { HttpClientResponse } from "effect/http/HttpClientResponse";

/** One request to the Anthropic Messages API on Bedrock, as the caller's Anthropic client built it. */
export interface AnthropicMessagesRequest {
  /**
   * The request body, sent byte for byte. Its `model` is one of the bound
   * model ids (IAM is scoped to exactly those).
   */
  body: Uint8Array | string;
  /**
   * Anthropic headers to send, e.g. `anthropic-version` and `anthropic-beta`.
   * Credential and transport headers (`authorization`, `x-api-key`, `host`,
   * `content-length`, `x-amz-*`) are dropped: the binding signs the request.
   * @default { "content-type": "application/json", "anthropic-version": "2023-06-01" }
   */
  headers?: Readonly<Record<string, string>>;
  /**
   * The operation under `/anthropic/v1/`.
   * @default "messages"
   */
  path?: "messages" | "messages/count_tokens";
}

/**
 * The request never got an answer from Bedrock: the host's credentials could
 * not be resolved, the request could not be signed, or the connection failed.
 * An answer with an error status is not a failure: it is returned as is.
 */
export class AnthropicMessagesError extends Data.TaggedError("BedrockAnthropicMessagesError")<{
  readonly reason: "credentials" | "signing" | "transport";
  readonly message: string;
  readonly cause: unknown;
}> {}

/**
 * Runtime binding for the Anthropic Messages API that Bedrock serves at
 * `https://bedrock-runtime.{region}.amazonaws.com/anthropic/v1/messages`:
 * the protocol of Anthropic's own API, so an Anthropic client or agent
 * runtime works unchanged. The request body and the response (status,
 * headers, and a JSON or server-sent-event body) pass through untouched.
 * Each request is signed with SigV4 using the host's AWS identity, so no
 * Bedrock API key is created or stored.
 *
 * The binding grants `bedrock:InvokeModel` and
 * `bedrock:InvokeModelWithResponseStream` on exactly the bound models. A
 * model reference may be a foundation-model id, a cross-region inference
 * profile id (e.g. `us.anthropic.claude-sonnet-5-5`), or a full Bedrock ARN.
 * Requests go to the region of the stack's AWS environment.
 *
 * Bedrock refuses a `metadata` field it does not recognise with HTTP 400,
 * so leave out the `metadata.user_id` an Anthropic client adds.
 *
 * Prefer {@link Converse} when the caller is not already an Anthropic
 * client: it is model-agnostic and its request and events are typed.
 *
 * ### Sending Messages
 * **Example:** Stream a Reply
 * ```typescript
 * // init
 * const messages = yield* Bedrock.AnthropicMessages("us.anthropic.claude-sonnet-5-5");
 *
 * // runtime: the body is an Anthropic Messages request
 * const response = yield* messages({
 *   body: JSON.stringify({
 *     model: "us.anthropic.claude-sonnet-5-5",
 *     max_tokens: 256,
 *     stream: true,
 *     messages: [{ role: "user", content: "Say hello." }],
 *   }),
 * });
 * // response.status, response.headers, and response.stream (server-sent events)
 * ```
 *
 * **Example:** Forward an Anthropic Client's Request
 * ```typescript
 * const response = yield* messages({
 *   body: yield* request.arrayBuffer.pipe(Effect.map((bytes) => new Uint8Array(bytes))),
 *   headers: { "anthropic-beta": request.headers["anthropic-beta"] ?? "" },
 * });
 * return HttpServerResponse.stream(response.stream, {
 *   status: response.status,
 *   contentType: response.headers["content-type"],
 * });
 * ```
 *
 * @binding
 */
export interface AnthropicMessages extends Binding.Service<
  AnthropicMessages,
  "AWS.Bedrock.AnthropicMessages",
  (
    model: string,
    ...additionalModels: string[]
  ) => Effect.Effect<
    (
      request: AnthropicMessagesRequest,
    ) => Effect.Effect<HttpClientResponse, AnthropicMessagesError, RuntimeContext>,
    ConfigError
  >
> {}
export const AnthropicMessages = Binding.Service<AnthropicMessages>(
  "AWS.Bedrock.AnthropicMessages",
);

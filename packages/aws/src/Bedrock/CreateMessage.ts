import * as Binding from "alchemy/Binding";
import * as Data from "effect/Data";
import type * as Effect from "effect/Effect";
import type * as Stream from "effect/Stream";

/** A request to Anthropic's Messages API, as an Anthropic client writes it. */
export interface CreateMessageRequest {
  /**
   * The request's JSON. Its `model` must be one of the models the binding was
   * created with, and `stream: true` has the answer arrive as server-sent events.
   */
  readonly body: string;
  /**
   * Anthropic's own headers, e.g. `anthropic-beta`.
   *
   * `anthropic-version` is `2023-06-01` unless it is set here.
   */
  readonly headers?: Readonly<Record<string, string>>;
}

/** The HTTP response, whatever its status: an error's body is Anthropic's error JSON. */
export interface CreateMessageResponse {
  readonly status: number;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: Stream.Stream<Uint8Array, CreateMessageError>;
}

/** Bedrock could not be reached, or its response broke off. */
export class CreateMessageError extends Data.TaggedError("CreateMessageError")<{
  readonly message: string;
}> {}

/**
 * Runtime binding for Anthropic's Messages API on Amazon Bedrock
 * (`POST /anthropic/v1/messages` on `bedrock-runtime`): Claude, called with
 * the requests and responses of Anthropic's own API, and signed with the
 * host's role instead of an API key.
 *
 * The request goes out and the response comes back as they are, so any client
 * written for Anthropic's API can sit on top. `AIAWS.AnthropicModel` in
 * `@alchemy.run/ai/AWS` is Effect AI's. For the models of other providers, and
 * for one API over all of them, use {@link Converse}.
 *
 * The binding grants the function `bedrock:InvokeModel` and
 * `bedrock:InvokeModelWithResponseStream` on exactly the bound models. A model
 * is named as in {@link Converse}, most often by a cross-region inference
 * profile id such as `us.anthropic.claude-haiku-5-5`. Nothing is tried again:
 * a rate limit is a response with status 429.
 *
 * ### Creating a Message
 * **Example:** Ask Claude a Question
 * ```typescript
 * // init
 * const createMessage = yield* Bedrock.CreateMessage("us.anthropic.claude-haiku-5-5");
 *
 * // runtime
 * const response = yield* createMessage({
 *   body: JSON.stringify({
 *     model: "us.anthropic.claude-haiku-5-5",
 *     max_tokens: 1024,
 *     messages: [{ role: "user", content: "Say hello." }],
 *   }),
 * });
 * const json = yield* response.body.pipe(Stream.decodeText(), Stream.mkString);
 * ```
 *
 * **Example:** Stream the Answer to the Caller
 * ```typescript
 * const response = yield* createMessage({
 *   body: JSON.stringify({
 *     model: "us.anthropic.claude-haiku-5-5",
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
 */
export interface CreateMessage extends Binding.Service<
  CreateMessage,
  "AWS.Bedrock.CreateMessage",
  (
    model: string,
    ...additionalModels: string[]
  ) => Effect.Effect<
    (request: CreateMessageRequest) => Effect.Effect<CreateMessageResponse, CreateMessageError>
  >
> {}
export const CreateMessage = Binding.Service<CreateMessage>("AWS.Bedrock.CreateMessage");

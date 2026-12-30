import * as Binding from "alchemy/Binding";
import * as Data from "effect/Data";
import type * as Effect from "effect/Effect";
import type * as Stream from "effect/Stream";

/** A request to OpenAI's Responses API, as an OpenAI client writes it. */
export interface CreateResponseRequest {
  /**
   * The request's JSON. Its `model` must be one of the models the binding was
   * created with, and `stream: true` has the answer arrive as server-sent events.
   */
  readonly body: string;
  /** Headers to send beside the signature, e.g. `x-amzn-bedrock-guardrailidentifier`. */
  readonly headers?: Readonly<Record<string, string>>;
}

/** The HTTP response, whatever its status: an error's body is OpenAI's error JSON. */
export interface CreateResponseResponse {
  readonly status: number;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: Stream.Stream<Uint8Array, CreateResponseError>;
}

/** Bedrock could not be reached, or its response broke off. */
export class CreateResponseError extends Data.TaggedError("CreateResponseError")<{
  readonly message: string;
}> {}

/**
 * Runtime binding for OpenAI's Responses API on Amazon Bedrock
 * (`POST /openai/v1/responses` on `bedrock-runtime`): the GPT models, called
 * with the requests and responses of OpenAI's own API, and signed with the
 * host's role instead of an API key.
 *
 * The request goes out and the response comes back as they are, so any client
 * written for OpenAI's API can sit on top. `AIAWS.OpenAIModel` in
 * `@alchemy.run/ai/AWS` is Effect AI's. For OpenAI's open-weight models
 * (`gpt-oss`), and for one API over every provider's, use {@link Converse}.
 *
 * The binding grants the function `bedrock:InvokeModel` and
 * `bedrock:InvokeModelWithResponseStream` on exactly the bound models, and
 * `bedrock:InvokeModel` on the account's default project, which responses
 * belong to. A model is named by a cross-region inference profile id such as
 * `us.openai.gpt-6-luna`. Nothing is tried again: a rate limit is a response
 * with status 429.
 *
 * Bedrock stores each response for 30 days unless the request says
 * `store: false`.
 *
 * ### Creating a Response
 * **Example:** Ask a GPT Model a Question
 * ```typescript
 * // init
 * const createResponse = yield* Bedrock.CreateResponse("us.openai.gpt-6-luna");
 *
 * // runtime
 * const response = yield* createResponse({
 *   body: JSON.stringify({
 *     model: "us.openai.gpt-6-luna",
 *     input: "Say hello.",
 *     store: false,
 *   }),
 * });
 * const json = yield* response.body.pipe(Stream.decodeText(), Stream.mkString);
 * ```
 *
 * **Example:** Stream the Answer to the Caller
 * ```typescript
 * const response = yield* createResponse({
 *   body: JSON.stringify({
 *     model: "us.openai.gpt-6-luna",
 *     input: "Write a haiku.",
 *     stream: true,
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
export interface CreateResponse extends Binding.Service<
  CreateResponse,
  "AWS.Bedrock.CreateResponse",
  (
    model: string,
    ...additionalModels: string[]
  ) => Effect.Effect<
    (request: CreateResponseRequest) => Effect.Effect<CreateResponseResponse, CreateResponseError>
  >
> {}
export const CreateResponse = Binding.Service<CreateResponse>("AWS.Bedrock.CreateResponse");

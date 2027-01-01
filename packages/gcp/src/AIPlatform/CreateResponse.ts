import * as Binding from "alchemy/Binding";
import * as Data from "effect/Data";
import type * as Effect from "effect/Effect";
import type * as Stream from "effect/Stream";

/** One of OpenAI's models on Vertex AI, addressed by its id under a location. */
export interface OpenAIPublisherModel {
  /** The model's id on Vertex AI, e.g. `gpt-6-luna`. */
  model: string;
  /**
   * Location serving the model: `global` routes to any region with capacity,
   * and `us` stays in the United States. OpenAI's models have no others.
   * @default "global"
   */
  location?: string;
}

/** A request to OpenAI's Responses API, as an OpenAI client writes it. */
export interface CreateResponseRequest {
  /**
   * The request's JSON. The bound model answers, whatever `model` says, and
   * `stream: true` has the answer arrive as server-sent events.
   */
  readonly body: string;
  /** Headers to send beside the host's token. */
  readonly headers?: Readonly<Record<string, string>>;
}

/** The HTTP response, whatever its status: an error's body is JSON, from OpenAI or Google. */
export interface CreateResponseResponse {
  readonly status: number;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: Stream.Stream<Uint8Array, CreateResponseError>;
}

/** Vertex AI could not be reached, or its response broke off. */
export class CreateResponseError extends Data.TaggedError("CreateResponseError")<{
  readonly message: string;
}> {}

/**
 * Runtime binding for OpenAI's Responses API on Vertex AI: the GPT models,
 * called with the requests and responses of OpenAI's own API, as the host's
 * service account instead of with an API key.
 *
 * Any client written for OpenAI's Responses API can sit on top.
 * `AIGCP.OpenAIModel` in `@alchemy.run/ai/GCP` is Effect AI's. For Gemini, use
 * {@link GenerateContent}, and for Claude, {@link CreateMessage}.
 *
 * Provide {@link CreateResponseHttp}. At deploy time it grants the host's
 * runtime service account `roles/aiplatform.user` on the project: Vertex AI
 * publisher models have no resource-level IAM policy. Google gives access to
 * OpenAI's models on application, and until your project has it and the model
 * is enabled in Model Garden, calls answer 404. Nothing is tried again: a
 * rate limit is a response with status 429.
 *
 * ### Creating a Response
 * **Example:** Ask a GPT model a question
 * ```typescript
 * // init
 * const createResponse = yield* GCP.AIPlatform.CreateResponse("gpt-6-luna");
 *
 * // runtime
 * const response = yield* createResponse({
 *   body: JSON.stringify({ input: "Say hello.", store: false }),
 * });
 * const json = yield* response.body.pipe(Stream.decodeText(), Stream.mkString);
 * ```
 *
 * **Example:** Keep requests in the United States
 * ```typescript
 * const createResponse = yield* GCP.AIPlatform.CreateResponse({
 *   model: "gpt-6-luna",
 *   location: "us",
 * });
 * ```
 *
 * **Example:** Stream the answer to the caller
 * ```typescript
 * const response = yield* createResponse({
 *   body: JSON.stringify({ input: "Write a haiku.", stream: true }),
 * });
 * return HttpServerResponse.stream(response.body, {
 *   status: response.status,
 *   contentType: "text/event-stream",
 * });
 * ```
 *
 * @binding
 * @category AIPlatform
 */
export interface CreateResponse extends Binding.Service<
  CreateResponse,
  "GCP.AIPlatform.CreateResponse",
  (
    model: string | OpenAIPublisherModel,
  ) => Effect.Effect<
    (request: CreateResponseRequest) => Effect.Effect<CreateResponseResponse, CreateResponseError>
  >
> {}

export const CreateResponse = Binding.Service<CreateResponse>("GCP.AIPlatform.CreateResponse");

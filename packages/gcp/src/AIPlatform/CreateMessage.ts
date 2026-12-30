import * as Binding from "alchemy/Binding";
import * as Data from "effect/Data";
import type * as Effect from "effect/Effect";
import type * as Stream from "effect/Stream";

/** A Claude on Vertex AI, addressed by its id under a location. */
export interface AnthropicPublisherModel {
  /**
   * The model's id on Vertex AI, e.g. `claude-opus-5-5`, or
   * `claude-haiku-4-5@20251001` for a model older than Claude 4.6.
   */
  model: string;
  /**
   * Location serving the model: `global` routes to any region with capacity,
   * `us` and `eu` stay in that geography, and a region (e.g. `us-east5`)
   * serves Claude Sonnet 4.6 and older.
   * @default "global"
   */
  location?: string;
}

/** A request to Anthropic's Messages API, as an Anthropic client writes it. */
export interface CreateMessageRequest {
  /**
   * The request's JSON. The bound model answers, whatever `model` says, and
   * `stream: true` has the answer arrive as server-sent events.
   */
  readonly body: string;
  /**
   * Anthropic's own headers, e.g. `anthropic-beta`. `anthropic-version` is
   * left out: Vertex AI has a version of its own.
   */
  readonly headers?: Readonly<Record<string, string>>;
}

/** The HTTP response, whatever its status: an error's body is JSON, from Anthropic or Google. */
export interface CreateMessageResponse {
  readonly status: number;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: Stream.Stream<Uint8Array, CreateMessageError>;
}

/** Vertex AI could not be reached, or its response broke off. */
export class CreateMessageError extends Data.TaggedError("CreateMessageError")<{
  readonly message: string;
}> {}

/**
 * Runtime binding for Anthropic's Messages API on Vertex AI: Claude, called
 * with the requests and responses of Anthropic's own API, as the host's
 * service account instead of with an API key.
 *
 * Any client written for Anthropic's API can sit on top: the binding moves
 * the model into the URL and sets the version Vertex AI takes.
 * `AIGCP.AnthropicModel` in `@alchemy.run/ai/GCP` is Effect AI's. For Gemini,
 * use {@link GenerateContent}.
 *
 * Provide {@link CreateMessageHttp}. At deploy time it grants the host's
 * runtime service account `roles/aiplatform.user` on the project: Vertex AI
 * publisher models have no resource-level IAM policy. Enable the model in
 * Model Garden first, or its calls answer 404. Nothing is tried again: a rate
 * limit is a response with status 429.
 *
 * ### Creating a Message
 * **Example:** Ask Claude a question
 * ```typescript
 * // init
 * const createMessage = yield* GCP.AIPlatform.CreateMessage("claude-haiku-5-5");
 *
 * // runtime
 * const response = yield* createMessage({
 *   body: JSON.stringify({
 *     max_tokens: 1024,
 *     messages: [{ role: "user", content: "Say hello." }],
 *   }),
 * });
 * const json = yield* response.body.pipe(Stream.decodeText(), Stream.mkString);
 * ```
 *
 * **Example:** Keep requests in the European Union
 * ```typescript
 * const createMessage = yield* GCP.AIPlatform.CreateMessage({
 *   model: "claude-opus-5-5",
 *   location: "eu",
 * });
 * ```
 *
 * **Example:** Stream the answer to the caller
 * ```typescript
 * const response = yield* createMessage({
 *   body: JSON.stringify({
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
 * @category AIPlatform
 */
export interface CreateMessage extends Binding.Service<
  CreateMessage,
  "GCP.AIPlatform.CreateMessage",
  (
    model: string | AnthropicPublisherModel,
  ) => Effect.Effect<
    (request: CreateMessageRequest) => Effect.Effect<CreateMessageResponse, CreateMessageError>
  >
> {}

export const CreateMessage = Binding.Service<CreateMessage>("GCP.AIPlatform.CreateMessage");

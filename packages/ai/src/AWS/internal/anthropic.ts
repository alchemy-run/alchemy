/**
 * Effect AI's Anthropic model over `Bedrock.CreateMessage`. Kept apart from
 * `AnthropicModel.ts`, which loads it on demand: it needs the optional
 * `@effect/ai-anthropic`.
 *
 * @internal
 */
import type * as Bedrock from "@alchemy.run/aws/Bedrock";
import { AnthropicClient } from "@effect/ai-anthropic";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientError from "effect/http/HttpClientError";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import { anthropicLanguageModel, type AnthropicParameters } from "../../internal/anthropic.ts";

type CreateMessage = (
  request: Bedrock.CreateMessageRequest,
) => Effect.Effect<Bedrock.CreateMessageResponse, Bedrock.CreateMessageError>;

/** An HTTP client whose every request is a message: the only one Effect AI's model makes. */
const httpClient = (createMessage: CreateMessage) =>
  HttpClient.make((request) => {
    const { body } = request;
    const transport = (cause: Bedrock.CreateMessageError) =>
      new HttpClientError.HttpClientError({
        reason: new HttpClientError.TransportError({
          request,
          cause,
          description: cause.message,
        }),
      });
    return Effect.gen(function* () {
      const response = yield* createMessage({
        body: body._tag === "Uint8Array" ? new TextDecoder().decode(body.body) : "",
        headers: Object.fromEntries(
          Object.entries(request.headers).filter(([name]) => name.startsWith("anthropic-")),
        ),
      });
      const stream = yield* Stream.toReadableStreamEffect(response.body);
      return HttpClientResponse.fromWeb(
        request,
        new Response(stream, { status: response.status, headers: response.headers }),
      );
    }).pipe(Effect.mapError(transport));
  });

/** The Claude named `model` on Bedrock, called through `createMessage`. */
export const bedrockLanguageModel = (
  model: string,
  parameters: AnthropicParameters | undefined,
  createMessage: CreateMessage,
) =>
  anthropicLanguageModel(
    model,
    parameters,
    AnthropicClient.layer({}).pipe(
      Layer.provide(Layer.succeed(HttpClient.HttpClient, httpClient(createMessage))),
    ),
  );

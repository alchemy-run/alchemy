/**
 * Claude behind Anthropic's Messages API, which Anthropic serves itself and
 * clouds serve too: the same parameters, wherever the request goes.
 *
 * @internal
 */
import { AnthropicClient, AnthropicLanguageModel } from "@effect/ai-anthropic";
import type { LanguageModel } from "effect/ai";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientError from "effect/http/HttpClientError";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import { governCache } from "../PromptCache.ts";
import { providing, type RoundSettings, withRoundSettings } from "../RoundSettings.ts";
import { claudeSettings, withClaudeTools } from "./claude.ts";

/** Request parameters every call is made with, as Anthropic names them. */
export type AnthropicParameters = Omit<typeof AnthropicLanguageModel.Config.Service, "model">;

/** What a harness asks of a round, less what `parameters` already says, as Anthropic takes it. */
const configOf = (
  model: string,
  settings: RoundSettings,
  parameters: AnthropicParameters = {},
): typeof AnthropicLanguageModel.Config.Service => {
  const { maxTokens, temperature, topP, thinking, effort } = claudeSettings(model, settings, {
    maxTokens: parameters.max_tokens,
    samples: [parameters.temperature, parameters.top_p, parameters.top_k].some(
      (each) => each != null,
    ),
    thinks: parameters.thinking != null || parameters.output_config?.effort != null,
  });
  return {
    ...(maxTokens !== undefined ? { max_tokens: maxTokens } : {}),
    ...(temperature !== undefined ? { temperature } : {}),
    ...(topP !== undefined ? { top_p: topP } : {}),
    ...(thinking !== undefined ? { thinking } : {}),
    ...(effort !== undefined ? { output_config: { ...parameters.output_config, effort } } : {}),
  };
};

/**
 * The Claude named `model` as `client` reaches it. It answers each round as
 * the harness asks and caches what the harness marks, except where
 * `parameters` say otherwise.
 */
export const anthropicLanguageModel = <E, R>(
  model: string,
  parameters: AnthropicParameters | undefined,
  client: Layer.Layer<AnthropicClient.AnthropicClient, E, R>,
): Layer.Layer<LanguageModel.LanguageModel, E, R> => {
  const claude = withRoundSettings(
    withClaudeTools(
      AnthropicLanguageModel.layer({ model, config: parameters }).pipe(Layer.provide(client)),
    ),
    (settings) => providing(AnthropicLanguageModel.Config, configOf(model, settings, parameters)),
  );
  const caching = parameters?.cache_control;
  return caching === undefined ? claude : governCache(claude, caching);
};

/** One request to `POST /v1/messages`: its JSON, and Anthropic's own headers. */
export interface MessagesRequest {
  readonly body: string;
  readonly headers: Readonly<Record<string, string>>;
}

/** Sends a request the way a cloud takes it, and gives its response whatever the status. */
export type SendMessages = (
  request: MessagesRequest,
) => Effect.Effect<Response, { readonly message: string }>;

/** A cloud binding's answer, whose body is a `Stream`, as the web's `Response`. */
export const responseOf = <E>({
  status,
  headers,
  body,
}: {
  readonly status: number;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: Stream.Stream<Uint8Array, E>;
}): Effect.Effect<Response> =>
  Effect.map(
    Stream.toReadableStreamEffect(body),
    (stream) => new Response(stream, { status, headers }),
  );

/** An HTTP client whose every request is a message: the only one Effect AI's model makes. */
const httpClient = (send: SendMessages) =>
  HttpClient.make((request) =>
    send({
      body: request.body._tag === "Uint8Array" ? new TextDecoder().decode(request.body.body) : "",
      headers: Object.fromEntries(
        Object.entries(request.headers).filter(([name]) => name.startsWith("anthropic-")),
      ),
    }).pipe(
      Effect.map((response) => HttpClientResponse.fromWeb(request, response)),
      Effect.mapError(
        (cause) =>
          new HttpClientError.HttpClientError({
            reason: new HttpClientError.TransportError({
              request,
              cause,
              description: cause.message,
            }),
          }),
      ),
    ),
  );

/** The Claude named `model` on a cloud, whose requests go out through `send`. */
export const hostedLanguageModel = (
  model: string,
  parameters: AnthropicParameters | undefined,
  send: SendMessages,
): Layer.Layer<LanguageModel.LanguageModel> =>
  anthropicLanguageModel(
    model,
    parameters,
    AnthropicClient.layer({}).pipe(
      Layer.provide(Layer.succeed(HttpClient.HttpClient, httpClient(send))),
    ),
  );

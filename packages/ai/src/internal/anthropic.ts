/**
 * Claude behind Anthropic's Messages API, which Anthropic serves itself and
 * clouds serve too: the same parameters, wherever the request goes.
 *
 * @internal
 */
import { AnthropicClient, AnthropicLanguageModel } from "@effect/ai-anthropic";
import type { LanguageModel } from "effect/ai";
import * as Layer from "effect/Layer";
import { governCache } from "../PromptCache.ts";
import { providing, type RoundSettings, withRoundSettings } from "../RoundSettings.ts";
import { claudeSettings, withClaudeTools } from "./claude.ts";
import { hostedClient, type SendRequest } from "./hosted.ts";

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

/** The Claude named `model` on a cloud, whose requests to `POST /v1/messages` go out through `send`. */
export const hostedLanguageModel = (
  model: string,
  parameters: AnthropicParameters | undefined,
  send: SendRequest,
): Layer.Layer<LanguageModel.LanguageModel> =>
  anthropicLanguageModel(
    model,
    parameters,
    AnthropicClient.layer({}).pipe(Layer.provide(hostedClient(send, "anthropic-"))),
  );

/**
 * OpenAI's models behind its Responses API, which OpenAI serves itself and
 * clouds serve too: the same parameters, wherever the request goes.
 *
 * @internal
 */
import { OpenAiClient, OpenAiLanguageModel } from "@effect/ai-openai";
import type { LanguageModel } from "effect/ai";
import * as Layer from "effect/Layer";
import {
  providing,
  type ReasoningLevel,
  type RoundSettings,
  withRoundSettings,
} from "../RoundSettings.ts";
import { hostedClient, type SendRequest } from "./hosted.ts";

/** Request parameters every call is made with, as OpenAI names them. */
export type OpenAIParameters = Omit<typeof OpenAiLanguageModel.Config.Service, "model">;

type Effort = Exclude<ReasoningLevel, "none">;
const EFFORTS: ReadonlyArray<Effort> = ["minimal", "low", "medium", "high", "xhigh", "max"];

/** The efforts a reasoning model takes, least and most. It refuses a request with any other. */
const effortsOf = (model: string): readonly [Effort, Effort] => {
  if (/^gpt-5(-mini|-nano)?(-\d{4}|$)/.test(model)) return ["minimal", "high"];
  if (model.startsWith("gpt-5-pro")) return ["high", "high"];
  if (/^(o\d|gpt-5(\.1)?(-|$))/.test(model)) return ["low", "high"];
  const most = /^gpt-5\.[2-5]/.test(model) ? "xhigh" : "max";
  return [/^gpt-5\.\d+-pro/.test(model) ? "medium" : "low", most];
};

const effortOf = (model: string, level: ReasoningLevel): Effort => {
  const [least, most] = effortsOf(model).map((each) => EFFORTS.indexOf(each)) as [number, number];
  const asked = level === "none" ? 0 : EFFORTS.indexOf(level);
  return EFFORTS[Math.min(Math.max(asked, least), most)]!;
};

/** A model's name at OpenAI, under what a fine-tune or Amazon Bedrock puts before it. */
const nameOf = (id: string) => id.replace(/^ft:|^(?:[a-z-]+\.)?openai\./, "");

/** What a harness asks of a round, less what `parameters` already says, as OpenAI takes it. */
const configOf = (
  id: string,
  { maxTokens, temperature, topP, reasoning }: RoundSettings,
  parameters: OpenAIParameters = {},
): typeof OpenAiLanguageModel.Config.Service => {
  const model = nameOf(id);
  // As Effect AI tells them apart: the others think, and take no temperature.
  const samples = !(
    parameters.reasoningModel ??
    !/^(?:gpt-[34]|chatgpt-|chat-latest|gpt-\d+(?:\.\d+)?-chat)/.test(model)
  );
  return {
    ...(maxTokens !== undefined && parameters.max_output_tokens == null
      ? { max_output_tokens: maxTokens }
      : {}),
    ...(samples && temperature !== undefined && parameters.temperature == null
      ? { temperature }
      : {}),
    ...(samples && topP !== undefined && parameters.top_p == null ? { top_p: topP } : {}),
    ...(!samples && reasoning !== undefined && parameters.reasoning?.effort == null
      ? { reasoning: { ...parameters.reasoning, effort: effortOf(model, reasoning) } }
      : {}),
  };
};

/**
 * OpenAI's `model` as `client` reaches it. It answers each round as the
 * harness asks, except where `parameters` say otherwise.
 */
export const openaiLanguageModel = <E, R>(
  model: string,
  parameters: OpenAIParameters | undefined,
  client: Layer.Layer<OpenAiClient.OpenAiClient, E, R>,
): Layer.Layer<LanguageModel.LanguageModel, E, R> =>
  withRoundSettings(
    OpenAiLanguageModel.layer({ model, config: parameters }).pipe(Layer.provide(client)),
    (settings) => providing(OpenAiLanguageModel.Config, configOf(model, settings, parameters)),
  );

/** OpenAI's `model` on a cloud, whose requests to `POST /v1/responses` go out through `send`. */
export const hostedLanguageModel = (
  model: string,
  parameters: OpenAIParameters | undefined,
  send: SendRequest,
): Layer.Layer<LanguageModel.LanguageModel> =>
  openaiLanguageModel(
    model,
    parameters,
    OpenAiClient.layer({}).pipe(Layer.provide(hostedClient(send, "openai-"))),
  );

/**
 * `AI.Model` Layers on OpenAI, through Effect AI's `@effect/ai-openai`.
 *
 * @module
 */
import { OpenAiClient, OpenAiLanguageModel } from "@effect/ai-openai";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import type { List } from "../Middleware.ts";
import type { ModelClass, ModelOptions as HarnessOptions } from "../Model.ts";
import {
  providing,
  type ReasoningLevel,
  type RoundSettings,
  withRoundSettings,
} from "../RoundSettings.ts";

/** Which of OpenAI's models answers, and with what key and parameters. */
export interface ModelOptions extends HarnessOptions {
  /** The model's id at OpenAI, e.g. `"gpt-5.4-mini"`. */
  readonly model: (string & {}) | OpenAiLanguageModel.Model;
  /**
   * The OpenAI API key. A `Config` is read where the Layer is built, in
   * the runtime's Construction phase, so the deploy binds it as a secret.
   *
   * @default Config.Redacted("OPENAI_API_KEY")
   */
  readonly apiKey?: Config.Config<Redacted.Redacted<string>> | Redacted.Redacted<string>;
  /**
   * The base URL of the API, to go through a proxy or a compatible endpoint.
   *
   * @default OpenAI's own API
   */
  readonly apiUrl?: string;
  /**
   * Request parameters every call is made with: `temperature, reasoning`, and
   * the rest of OpenAI's. What you set here wins over what the harness asks for.
   */
  readonly parameters?: Omit<typeof OpenAiLanguageModel.Config.Service, "model">;
}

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

/** What a harness asks of a round, less what `parameters` already says, as OpenAI takes it. */
const configOf = (
  id: string,
  { maxTokens, temperature, topP, reasoning }: RoundSettings,
  parameters: ModelOptions["parameters"] = {},
): typeof OpenAiLanguageModel.Config.Service => {
  const model = id.replace(/^ft:/, "");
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
 * Back a model with one of OpenAI's. The key is read from
 * `OPENAI_API_KEY` unless you pass one.
 *
 * **Example:** A model on OpenAI
 * ```typescript
 * import * as AI from "@alchemy.run/ai";
 * import * as AIOpenAI from "@alchemy.run/ai/OpenAI";
 *
 * export class Smart extends AI.Model<Smart>()("smart") {}
 *
 * export const SmartLive = AIOpenAI.Model(Smart, { model: "gpt-5.4-mini" });
 * ```
 *
 * **Example:** A key of your own naming, and parameters
 * ```typescript
 * import * as AI from "@alchemy.run/ai";
 * import * as AIOpenAI from "@alchemy.run/ai/OpenAI";
 * import * as Config from "effect/Config";
 *
 * export class Smart extends AI.Model<Smart>()("smart") {}
 *
 * export const SmartLive = AIOpenAI.Model(Smart, {
 *   model: "gpt-5.4-mini",
 *   apiKey: Config.Redacted("TEAM_OPENAI_API_KEY"),
 *   parameters: { temperature: 0 },
 * });
 * ```
 *
 * @layer
 * @provides AI.Model
 * @peer @effect/ai-openai
 */
export const Model = <Self, const Ms extends List = List>(
  model: ModelClass<Self, string, Ms>,
  {
    model: id,
    apiKey = Config.Redacted("OPENAI_API_KEY"),
    apiUrl,
    parameters,
    ...harness
  }: ModelOptions,
): Layer.Layer<Self, Config.ConfigError> =>
  Layer.unwrap(
    Effect.gen(function* () {
      // Read here, while the runtime is constructed: that is what binds the secret.
      const key = Redacted.isRedacted(apiKey) ? apiKey : yield* apiKey;
      return model.layer(
        withRoundSettings(
          OpenAiLanguageModel.layer({ model: id, config: parameters }).pipe(
            Layer.provide(OpenAiClient.layer({ apiKey: key, apiUrl })),
            Layer.provide(FetchHttpClient.layer),
          ),
          (settings) => providing(OpenAiLanguageModel.Config, configOf(id, settings, parameters)),
        ),
        harness,
      );
    }),
  );

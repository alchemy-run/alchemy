/**
 * `AI.Model` Layers on Anthropic, through Effect AI's `@effect/ai-anthropic`.
 *
 * @module
 */
import { AnthropicClient, AnthropicLanguageModel } from "@effect/ai-anthropic";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import { claudeSettings } from "../internal/claude.ts";
import type { List } from "../Middleware.ts";
import type { ModelClass, ModelOptions as HarnessOptions } from "../Model.ts";
import { governCache } from "../PromptCache.ts";
import { providing, type RoundSettings, withRoundSettings } from "../RoundSettings.ts";

/** Which of Anthropic's models answers, and with what key and parameters. */
export interface ModelOptions extends HarnessOptions {
  /** The model's id at Anthropic, e.g. `"claude-opus-5-5"`. */
  readonly model: (string & {}) | AnthropicLanguageModel.Model;
  /**
   * The Anthropic API key. A `Config` is read where the Layer is built, in
   * the runtime's Construction phase, so the deploy binds it as a secret.
   *
   * @default Config.Redacted("ANTHROPIC_API_KEY")
   */
  readonly apiKey?: Config.Config<Redacted.Redacted<string>> | Redacted.Redacted<string>;
  /**
   * The base URL of the API, to go through a proxy or a compatible endpoint.
   *
   * @default Anthropic's own API
   */
  readonly apiUrl?: string;
  /**
   * Request parameters every call is made with: `max_tokens, metadata`, and
   * the rest of Anthropic's. `cache_control` also decides how long what the
   * harness caches lives, and `null` turns its caching off. What you set
   * here wins over what the harness asks for.
   */
  readonly parameters?: Omit<typeof AnthropicLanguageModel.Config.Service, "model">;
}

/** What a harness asks of a round, less what `parameters` already says, as Anthropic takes it. */
const configOf = (
  model: string,
  settings: RoundSettings,
  parameters: ModelOptions["parameters"] = {},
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
 * Back a model with one of Anthropic's. The key is read from
 * `ANTHROPIC_API_KEY` unless you pass one.
 *
 * Pi and OpenCode cache their prompts on it by themselves, for five minutes
 * after each use. `cache_control` in `parameters` changes that.
 *
 * **Example:** A model on Anthropic
 * ```typescript
 * import * as AI from "@alchemy.run/ai";
 * import * as AIAnthropic from "@alchemy.run/ai/Anthropic";
 *
 * export class Smart extends AI.Model<Smart>()("smart") {}
 *
 * export const SmartLive = AIAnthropic.Model(Smart, { model: "claude-opus-5-5" });
 * ```
 *
 * **Example:** Saying what the model can take
 * ```typescript
 * import * as AI from "@alchemy.run/ai";
 * import * as AIAnthropic from "@alchemy.run/ai/Anthropic";
 *
 * export class Smart extends AI.Model<Smart>()("smart") {}
 *
 * export const SmartLive = AIAnthropic.Model(Smart, {
 *   model: "claude-opus-5-5",
 *   contextWindow: 200_000,
 *   images: true,
 * });
 * ```
 *
 * **Example:** A key of your own naming, and parameters
 * ```typescript
 * import * as AI from "@alchemy.run/ai";
 * import * as AIAnthropic from "@alchemy.run/ai/Anthropic";
 * import * as Config from "effect/Config";
 *
 * export class Smart extends AI.Model<Smart>()("smart") {}
 *
 * export const SmartLive = AIAnthropic.Model(Smart, {
 *   model: "claude-opus-5-5",
 *   apiKey: Config.Redacted("TEAM_ANTHROPIC_API_KEY"),
 *   parameters: { max_tokens: 16_000 },
 * });
 * ```
 *
 * **Example:** Caching the prompt for an hour
 * ```typescript
 * import * as AI from "@alchemy.run/ai";
 * import * as AIAnthropic from "@alchemy.run/ai/Anthropic";
 *
 * export class Smart extends AI.Model<Smart>()("smart") {}
 *
 * export const SmartLive = AIAnthropic.Model(Smart, {
 *   model: "claude-opus-5-5",
 *   parameters: { cache_control: { type: "ephemeral", ttl: "1h" } },
 * });
 * ```
 *
 * @layer
 * @provides AI.Model
 * @peer @effect/ai-anthropic
 */
export const Model = <Self, const Ms extends List = List>(
  model: ModelClass<Self, string, Ms>,
  {
    model: id,
    apiKey = Config.Redacted("ANTHROPIC_API_KEY"),
    apiUrl,
    parameters,
    ...harness
  }: ModelOptions,
): Layer.Layer<Self, Config.ConfigError> =>
  Layer.unwrap(
    Effect.gen(function* () {
      // Read here, while the runtime is constructed: that is what binds the secret.
      const key = Redacted.isRedacted(apiKey) ? apiKey : yield* apiKey;
      const claude = withRoundSettings(
        AnthropicLanguageModel.layer({ model: id, config: parameters }).pipe(
          Layer.provide(AnthropicClient.layer({ apiKey: key, apiUrl })),
          Layer.provide(FetchHttpClient.layer),
        ),
        (settings) => providing(AnthropicLanguageModel.Config, configOf(id, settings, parameters)),
      );
      const caching = parameters?.cache_control;
      return model.layer(caching === undefined ? claude : governCache(claude, caching), harness);
    }),
  );

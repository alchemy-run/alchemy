/**
 * `AI.Model` Layers on AWS: the models Amazon Bedrock hosts.
 *
 * @module
 */
import * as Bedrock from "@alchemy.run/aws/Bedrock";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Predicate from "effect/Predicate";
import { claudeSettings, withClaudeTools } from "../internal/claude.ts";
import type { ModelClass, ModelOptions as HarnessOptions } from "../Model.ts";
import { providing, type RoundSettings, withRoundSettings } from "../RoundSettings.ts";

/** Which of Bedrock's models answers, and with what parameters. */
export interface ModelOptions extends HarnessOptions {
  /**
   * The model's id on Bedrock: a foundation-model id, a cross-region
   * inference profile id such as `"us.anthropic.claude-sonnet-5-5"`, or a
   * full Bedrock ARN. Most newer models answer only to an inference profile.
   */
  readonly model: string;
  /**
   * Inference parameters every call is made with. What you set here wins
   * over what the harness asks for.
   */
  readonly parameters?: Bedrock.LanguageModelParameters;
}

const isClaude = (modelId: string) => modelId.includes("anthropic.claude-");

/** What a harness asks of a round, less what `parameters` already says, as Converse takes it. */
const parametersOf = (
  modelId: string,
  settings: RoundSettings,
  parameters: Bedrock.LanguageModelParameters = {},
): Bedrock.LanguageModelCallParameters => {
  const given = parameters.additionalModelRequestFields;
  const fields = Predicate.isObject(given) ? given : {};
  if (!isClaude(modelId)) {
    const { maxTokens, temperature, topP } = settings;
    return {
      ...(parameters.maxTokens === undefined && maxTokens !== undefined ? { maxTokens } : {}),
      ...(parameters.temperature === undefined && temperature !== undefined ? { temperature } : {}),
      ...(parameters.topP === undefined && topP !== undefined ? { topP } : {}),
    };
  }
  const { thinking, effort, ...inference } = claudeSettings(modelId, settings, {
    maxTokens: parameters.maxTokens,
    samples:
      parameters.temperature !== undefined || parameters.topP !== undefined || "top_k" in fields,
    thinks: "thinking" in fields || "reasoning_config" in fields || "output_config" in fields,
  });
  if (thinking === undefined && effort === undefined) return inference;
  return {
    ...inference,
    additionalModelRequestFields: {
      ...fields,
      ...(thinking !== undefined ? { thinking } : {}),
      ...(effort !== undefined ? { output_config: { effort } } : {}),
    },
  };
};

/**
 * Back a model with one Amazon Bedrock hosts. There is no key: the host's
 * role is granted `bedrock:InvokeModel` and
 * `bedrock:InvokeModelWithResponseStream` on exactly this model.
 *
 * The model must be enabled for the account in the Bedrock console (Model
 * access), or its calls fail with `AccessDeniedException`.
 *
 * It calls Bedrock's Converse API, which every conversational model on
 * Bedrock answers. For Claude with the parameters of Anthropic's own API, use
 * `AIAWS.AnthropicModel`.
 *
 * **Example:** Claude on Bedrock
 * ```typescript
 * import * as AI from "@alchemy.run/ai";
 * import * as AIAWS from "@alchemy.run/ai/AWS";
 *
 * export class Smart extends AI.Model<Smart>()("smart") {}
 *
 * export const SmartLive = AIAWS.Model(Smart, {
 *   model: "us.anthropic.claude-sonnet-5-5",
 *   contextWindow: 200_000,
 *   images: true,
 * });
 * ```
 *
 * **Example:** With inference parameters
 * ```typescript
 * import * as AI from "@alchemy.run/ai";
 * import * as AIAWS from "@alchemy.run/ai/AWS";
 *
 * export class Fast extends AI.Model<Fast>()("fast") {}
 *
 * export const FastLive = AIAWS.Model(Fast, {
 *   model: "us.amazon.nova-micro-v1:0",
 *   parameters: { temperature: 0, maxTokens: 1024 },
 * });
 * ```
 *
 * @layer
 * @provides AI.Model
 * @peer @alchemy.run/aws
 */
export const Model = <Self>(
  model: ModelClass<Self, string>,
  { model: modelId, parameters, contextWindow, maxTokens, images }: ModelOptions,
) =>
  Layer.unwrap(
    Effect.gen(function* () {
      const languageModel = yield* Bedrock.LanguageModel(modelId, { parameters });
      const settled = withRoundSettings(
        isClaude(modelId) ? withClaudeTools(languageModel) : languageModel,
        (settings) =>
          providing(Bedrock.CurrentModelParameters, parametersOf(modelId, settings, parameters)),
      );
      return model.layer(settled, { contextWindow, maxTokens, images, id: modelId });
    }),
  ).pipe(Layer.provide(Bedrock.LanguageModelHttp));

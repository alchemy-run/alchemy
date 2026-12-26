/**
 * `AI.Model` Layers on AWS: the models Amazon Bedrock hosts.
 *
 * @module
 */
import * as Bedrock from "@alchemy.run/aws/Bedrock";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import type { ModelClass, ModelOptions as HarnessOptions } from "../Model.ts";

/** Which of Bedrock's models answers, and with what parameters. */
export interface ModelOptions extends Omit<HarnessOptions, "pdfs"> {
  /**
   * The model's id on Bedrock: a foundation-model id, a cross-region
   * inference profile id such as `"us.anthropic.claude-sonnet-5-5"`, or a
   * full Bedrock ARN. Most newer models answer only to an inference profile.
   */
  readonly model: string;
  /** Inference parameters every call is made with. */
  readonly parameters?: Bedrock.LanguageModelParameters;
}

/**
 * Back a model with one Amazon Bedrock hosts. There is no key: the host's
 * role is granted `bedrock:InvokeModel` and
 * `bedrock:InvokeModelWithResponseStream` on exactly this model.
 *
 * The model must be enabled for the account in the Bedrock console (Model
 * access), or its calls fail with `AccessDeniedException`.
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
      return model.layer(languageModel, { contextWindow, maxTokens, images, id: modelId });
    }),
  ).pipe(Layer.provide(Bedrock.LanguageModelHttp));

/**
 * `AI.Model` Layers on OpenAI's models as Amazon Bedrock hosts them, through
 * OpenAI's own Responses API.
 *
 * @module
 */
import * as Bedrock from "@alchemy.run/aws/Bedrock";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { responseOf } from "../internal/hosted.ts";
import { loadOpenAI } from "../internal/loadProvider.ts";
import type { OpenAIParameters } from "../internal/openai.ts";
import type { List } from "../Middleware.ts";
import type { ModelClass, ModelOptions as HarnessOptions } from "../Model.ts";

/** Which of OpenAI's models on Bedrock answers, and with what parameters. */
export interface OpenAIModelOptions extends HarnessOptions {
  /**
   * The model's cross-region inference profile on Bedrock, such as
   * `"us.openai.gpt-6-luna"`, or `"global.openai.gpt-6-luna"` to have any
   * region answer.
   */
  readonly model: string;
  /**
   * Request parameters every call is made with, the same as `AIOpenAI.Model`
   * takes: `reasoning`, `max_output_tokens`, and the rest of OpenAI's. What
   * you set here wins over what the harness asks for.
   */
  readonly parameters?: OpenAIParameters;
}

/**
 * Back a model with one of OpenAI's on Amazon Bedrock, with the parameters of
 * OpenAI's own API: what works on `AIOpenAI.Model` works here. There is no
 * key: the host's role is granted `bedrock:InvokeModel` and
 * `bedrock:InvokeModelWithResponseStream` on exactly this model.
 *
 * It takes the GPT models. Bedrock serves the open-weight ones (`gpt-oss`)
 * through `AIAWS.Model` instead.
 *
 * **Example:** An OpenAI model on Bedrock
 * ```typescript
 * import * as AI from "@alchemy.run/ai";
 * import * as AIAWS from "@alchemy.run/ai/AWS";
 *
 * export class Fast extends AI.Model<Fast>()("fast") {}
 *
 * export const FastLive = AIAWS.OpenAIModel(Fast, { model: "us.openai.gpt-6-luna" });
 * ```
 *
 * **Example:** Keeping nothing on Bedrock
 *
 * Bedrock stores each response for 30 days, as OpenAI does, unless `store` is
 * `false`.
 * ```typescript
 * import * as AI from "@alchemy.run/ai";
 * import * as AIAWS from "@alchemy.run/ai/AWS";
 *
 * export class Fast extends AI.Model<Fast>()("fast") {}
 *
 * export const FastLive = AIAWS.OpenAIModel(Fast, {
 *   model: "us.openai.gpt-6-luna",
 *   parameters: { store: false, reasoning: { effort: "low" } },
 * });
 * ```
 *
 * @layer
 * @provides AI.Model
 * @peer @alchemy.run/aws
 * @peer @effect/ai-openai
 */
export const OpenAIModel = <Self, const Ms extends List = List>(
  model: ModelClass<Self, string, Ms>,
  { model: id, parameters, ...harness }: OpenAIModelOptions,
): Layer.Layer<Self> =>
  Layer.unwrap(
    Effect.gen(function* () {
      const { hostedLanguageModel } = yield* loadOpenAI("AIAWS.OpenAIModel");
      const createResponse = yield* Bedrock.CreateResponse(id);
      const gpt = hostedLanguageModel(id, parameters, (request) =>
        Effect.flatMap(createResponse(request), responseOf),
      );
      return model.layer(gpt, { ...harness, id });
    }),
  ).pipe(Layer.provide(Bedrock.CreateResponseHttp));

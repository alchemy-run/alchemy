/**
 * `AI.Model` Layers on OpenAI's models as Vertex AI hosts them.
 *
 * @module
 */
import * as AIPlatform from "@alchemy.run/gcp/AIPlatform";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { responseOf } from "../internal/hosted.ts";
import { loadOpenAI } from "../internal/loadProvider.ts";
import type { OpenAIParameters } from "../internal/openai.ts";
import type { List } from "../Middleware.ts";
import type { ModelClass, ModelOptions as HarnessOptions } from "../Model.ts";

/** Which of OpenAI's models on Vertex AI answers, from where, and with what parameters. */
export interface OpenAIModelOptions extends HarnessOptions {
  /** The model's id on Vertex AI, e.g. `"gpt-6-luna"`. */
  readonly model: string;
  /**
   * Location serving the model: `global` routes to any region with capacity,
   * and `us` stays in the United States. OpenAI's models have no others.
   *
   * @default "global"
   */
  readonly location?: string;
  /**
   * Request parameters every call is made with, the same as `AIOpenAI.Model`
   * takes: `reasoning`, `max_output_tokens`, and the rest of OpenAI's. What
   * you set here wins over what the harness asks for.
   */
  readonly parameters?: OpenAIParameters;
}

/**
 * Back a model with one of OpenAI's on Google Cloud's Vertex AI, with the
 * parameters of OpenAI's own API: what works on `AIOpenAI.Model` works here.
 * There is no key: the host's service account is granted
 * `roles/aiplatform.user`.
 *
 * Google gives access to OpenAI's models on application. Until your project
 * has it, and the model is enabled in Model Garden, calls answer 404.
 *
 * **Example:** An OpenAI model on Vertex AI
 * ```typescript
 * import * as AI from "@alchemy.run/ai";
 * import * as AIGCP from "@alchemy.run/ai/GCP";
 *
 * export class Fast extends AI.Model<Fast>()("fast") {}
 *
 * export const FastLive = AIGCP.OpenAIModel(Fast, { model: "gpt-6-luna" });
 * ```
 *
 * **Example:** In the United States, with parameters
 * ```typescript
 * import * as AI from "@alchemy.run/ai";
 * import * as AIGCP from "@alchemy.run/ai/GCP";
 *
 * export class Fast extends AI.Model<Fast>()("fast") {}
 *
 * export const FastLive = AIGCP.OpenAIModel(Fast, {
 *   model: "gpt-6-luna",
 *   location: "us",
 *   parameters: { reasoning: { effort: "low" } },
 * });
 * ```
 *
 * @layer
 * @provides AI.Model
 * @peer @alchemy.run/gcp
 * @peer @effect/ai-openai
 */
export const OpenAIModel = <Self, const Ms extends List = List>(
  model: ModelClass<Self, string, Ms>,
  { model: id, location, parameters, ...harness }: OpenAIModelOptions,
) =>
  Layer.unwrap(
    Effect.gen(function* () {
      const { hostedLanguageModel } = yield* loadOpenAI("AIGCP.OpenAIModel");
      const createResponse = yield* AIPlatform.CreateResponse({ model: id, location });
      const gpt = hostedLanguageModel(id, parameters, (request) =>
        Effect.flatMap(createResponse(request), responseOf),
      );
      return model.layer(gpt, harness);
    }),
  ).pipe(Layer.provide(AIPlatform.CreateResponseHttp));

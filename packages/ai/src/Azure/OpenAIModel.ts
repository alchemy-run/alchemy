/**
 * `AI.Model` Layers on OpenAI's models as Microsoft Foundry hosts them.
 *
 * @module
 */
import * as CognitiveServices from "@alchemy.run/azure/CognitiveServices";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { responseOf } from "../internal/hosted.ts";
import { loadOpenAI } from "../internal/loadProvider.ts";
import type { OpenAIParameters } from "../internal/openai.ts";
import type { List } from "../Middleware.ts";
import type { ModelClass, ModelOptions as HarnessOptions } from "../Model.ts";

/** Which of OpenAI's models answers, on which account, and with what parameters. */
export interface OpenAIModelOptions<E = never, R = never> extends HarnessOptions {
  /** The model's id at OpenAI, e.g. `"gpt-6-luna"`. */
  readonly model: string;
  /** The Azure AI services account the model is deployed on. */
  readonly account: Effect.Effect<CognitiveServices.Account, E, R>;
  /**
   * Name of the model's deployment on the account.
   *
   * @default the `model`, which is what Foundry names a deployment
   */
  readonly deployment?: string;
  /**
   * Request parameters every call is made with, the same as `AIOpenAI.Model`
   * takes: `reasoning`, `max_output_tokens`, and the rest of OpenAI's. What
   * you set here wins over what the harness asks for.
   */
  readonly parameters?: OpenAIParameters;
}

/**
 * Back a model with one of OpenAI's deployed on an Azure AI services account,
 * with the parameters of OpenAI's own API: what works on `AIOpenAI.Model`
 * works here. There is no key: the host's identity is granted a role with
 * exactly the right to create responses on the account.
 *
 * Deploy the model with `Azure.CognitiveServices.Deployment`, and yield the
 * deployment in your Stack. Without one its calls answer 404.
 *
 * **Example:** An OpenAI model on Azure
 * ```typescript
 * import * as AI from "@alchemy.run/ai";
 * import * as AIAzure from "@alchemy.run/ai/Azure";
 * import * as Azure from "@alchemy.run/azure";
 * import * as Effect from "effect/Effect";
 *
 * export const OpenAI = Azure.CognitiveServices.Account("OpenAI");
 *
 * export const Luna = Effect.gen(function* () {
 *   const account = yield* OpenAI;
 *   return yield* Azure.CognitiveServices.Deployment("Luna", {
 *     account: account.accountName,
 *     name: "gpt-6-luna",
 *     model: { format: "OpenAI", name: "gpt-6-luna" },
 *     sku: { name: "GlobalStandard", capacity: 10 },
 *   });
 * });
 *
 * export class Fast extends AI.Model<Fast>()("fast") {}
 *
 * export const FastLive = AIAzure.OpenAIModel(Fast, {
 *   model: "gpt-6-luna",
 *   account: OpenAI,
 * });
 * ```
 *
 * **Example:** A deployment with a name of its own, and parameters
 *
 * Azure stores each response for 30 days, as OpenAI does, unless `store` is
 * `false`.
 * ```typescript
 * import * as AI from "@alchemy.run/ai";
 * import * as AIAzure from "@alchemy.run/ai/Azure";
 * import * as Azure from "@alchemy.run/azure";
 *
 * export const OpenAI = Azure.CognitiveServices.Account("OpenAI");
 *
 * export class Fast extends AI.Model<Fast>()("fast") {}
 *
 * export const FastLive = AIAzure.OpenAIModel(Fast, {
 *   model: "gpt-6-luna",
 *   account: OpenAI,
 *   deployment: "chat",
 *   parameters: { store: false, reasoning: { effort: "low" } },
 * });
 * ```
 *
 * @layer
 * @provides AI.Model
 * @peer @alchemy.run/azure
 * @peer @effect/ai-openai
 */
export const OpenAIModel = <Self, E = never, R = never, const Ms extends List = List>(
  model: ModelClass<Self, string, Ms>,
  { model: id, account, deployment = id, parameters, ...harness }: OpenAIModelOptions<E, R>,
) =>
  Layer.unwrap(
    Effect.gen(function* () {
      const { hostedLanguageModel } = yield* loadOpenAI("AIAzure.OpenAIModel");
      const createResponse = yield* CognitiveServices.OpenAICreateResponse(yield* account);
      const gpt = Layer.unwrap(
        Effect.context<RuntimeContext>().pipe(
          Effect.map((runtime) =>
            hostedLanguageModel(id, parameters, ({ body, headers }) =>
              createResponse({
                headers,
                // Azure finds a deployment by its name, in the model's place.
                body: JSON.stringify({ ...JSON.parse(body), model: deployment }),
              }).pipe(Effect.flatMap(responseOf), Effect.provide(runtime)),
            ),
          ),
        ),
      );
      return model.layer(gpt, harness);
    }),
  ).pipe(Layer.provide(CognitiveServices.OpenAICreateResponseHttp));

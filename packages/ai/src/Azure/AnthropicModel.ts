/**
 * `AI.Model` Layers on Claude as Microsoft Foundry hosts it.
 *
 * @module
 */
import * as CognitiveServices from "@alchemy.run/azure/CognitiveServices";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import type { AnthropicParameters } from "../internal/anthropic.ts";
import { responseOf } from "../internal/hosted.ts";
import { loadAnthropic } from "../internal/loadProvider.ts";
import type { List } from "../Middleware.ts";
import type { ModelClass, ModelOptions as HarnessOptions } from "../Model.ts";

/** Which Claude answers, on which account, and with what parameters. */
export interface AnthropicModelOptions<E = never, R = never> extends HarnessOptions {
  /** The model's id at Anthropic, e.g. `"claude-opus-5-5"`. */
  readonly model: string;
  /** The Foundry account the model is deployed on. */
  readonly account: Effect.Effect<CognitiveServices.Account, E, R>;
  /**
   * Name of the model's deployment on the account.
   *
   * @default the `model`, which is what Foundry names a deployment
   */
  readonly deployment?: string;
  /**
   * Request parameters every call is made with, the same as
   * `AIAnthropic.Model` takes: `max_tokens`, `output_config`, and the rest of
   * Anthropic's. `cache_control` also decides how long what the harness
   * caches lives, and `null` turns its caching off. What you set here wins
   * over what the harness asks for.
   */
  readonly parameters?: AnthropicParameters;
}

/**
 * Back a model with a Claude deployed on a Microsoft Foundry account, with
 * the parameters of Anthropic's own API: what works on `AIAnthropic.Model`
 * works here. There is no key: the host's identity is granted a role with
 * exactly the right to call the account's models.
 *
 * Deploy the model on the account first, or its calls answer 404.
 *
 * Pi and OpenCode cache their prompts on it by themselves, for five minutes
 * after each use. `cache_control` in `parameters` changes that.
 *
 * **Example:** Claude on Microsoft Foundry
 * ```typescript
 * import * as AI from "@alchemy.run/ai";
 * import * as AIAzure from "@alchemy.run/ai/Azure";
 * import * as Azure from "@alchemy.run/azure";
 *
 * export const Foundry = Azure.CognitiveServices.Account("Foundry");
 *
 * export class Smart extends AI.Model<Smart>()("smart") {}
 *
 * export const SmartLive = AIAzure.AnthropicModel(Smart, {
 *   model: "claude-opus-5-5",
 *   account: Foundry,
 * });
 * ```
 *
 * **Example:** A deployment with a name of its own, caching for an hour
 * ```typescript
 * import * as AI from "@alchemy.run/ai";
 * import * as AIAzure from "@alchemy.run/ai/Azure";
 * import * as Azure from "@alchemy.run/azure";
 *
 * export const Foundry = Azure.CognitiveServices.Account("Foundry");
 *
 * export class Smart extends AI.Model<Smart>()("smart") {}
 *
 * export const SmartLive = AIAzure.AnthropicModel(Smart, {
 *   model: "claude-opus-5-5",
 *   account: Foundry,
 *   deployment: "smart",
 *   parameters: { cache_control: { type: "ephemeral", ttl: "1h" } },
 * });
 * ```
 *
 * @layer
 * @provides AI.Model
 * @peer @alchemy.run/azure
 * @peer @effect/ai-anthropic
 */
export const AnthropicModel = <Self, E = never, R = never, const Ms extends List = List>(
  model: ModelClass<Self, string, Ms>,
  { model: id, account, deployment = id, parameters, ...harness }: AnthropicModelOptions<E, R>,
) =>
  Layer.unwrap(
    Effect.gen(function* () {
      const { hostedLanguageModel } = yield* loadAnthropic("AIAzure.AnthropicModel");
      const createMessage = yield* CognitiveServices.AnthropicCreateMessage(yield* account);
      const claude = Layer.unwrap(
        Effect.context<RuntimeContext>().pipe(
          Effect.map((runtime) =>
            hostedLanguageModel(id, parameters, ({ body, headers }) =>
              createMessage({
                headers,
                // Foundry finds a deployment by its name, in the model's place.
                body: JSON.stringify({ ...JSON.parse(body), model: deployment }),
              }).pipe(Effect.flatMap(responseOf), Effect.provide(runtime)),
            ),
          ),
        ),
      );
      return model.layer(claude, harness);
    }),
  ).pipe(Layer.provide(CognitiveServices.AnthropicCreateMessageHttp));

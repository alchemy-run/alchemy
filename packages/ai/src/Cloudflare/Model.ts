/**
 * `AI.Model` Layers on Cloudflare: the models Cloudflare hosts.
 *
 * @module
 */
import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import type { List } from "../Middleware.ts";
import type { ModelClass, ModelOptions as HarnessOptions } from "../Model.ts";
import { providing, type RoundSettings, withRoundSettings } from "../RoundSettings.ts";

/** Which of Cloudflare's hosted models answers, and with what parameters. */
export type ModelOptions<E = never, R = never> = Parameters<
  Cloudflare.Workers.AIClient["model"]
>[0] & {
  /**
   * An AI Gateway to send each request through, which logs, caches and
   * rate-limits it. Without one, requests go straight to the model through
   * the Worker's AI binding.
   */
  gateway?: Effect.Effect<Cloudflare.AI.Gateway, E, R>;
} & HarnessOptions;

type WorkersAiOptions = Parameters<Cloudflare.Workers.AIClient["model"]>[0];
type WorkersAiParameters = NonNullable<WorkersAiOptions["parameters"]>;

/** What a harness asks of a round, less what `parameters` already says, as Workers AI takes it. */
const parametersOf = (
  { maxTokens, temperature, topP }: RoundSettings,
  parameters: WorkersAiParameters = {},
): WorkersAiParameters => ({
  ...(maxTokens !== undefined && parameters.maxTokens === undefined ? { maxTokens } : {}),
  ...(temperature !== undefined && parameters.temperature === undefined ? { temperature } : {}),
  ...(topP !== undefined && parameters.topP === undefined ? { topP } : {}),
});

/**
 * Back a model with one of the models Cloudflare hosts (the `@cf/...` ids).
 * It needs nothing beyond your Cloudflare account: no provider key.
 *
 * **Example:** Llama 3.3
 * ```typescript
 * import * as AI from "@alchemy.run/ai";
 * import * as AICloudflare from "@alchemy.run/ai/Cloudflare";
 *
 * export class Fast extends AI.Model<Fast>()("fast") {}
 *
 * export const FastLive = AICloudflare.Model(Fast, {
 *   model: "@cf/meta/llama-3.3-70b-instruct-fp8-fast",
 * });
 * ```
 *
 * **Example:** Through an AI Gateway
 * ```typescript
 * import * as AI from "@alchemy.run/ai";
 * import * as AICloudflare from "@alchemy.run/ai/Cloudflare";
 * import * as Cloudflare from "@alchemy.run/cloudflare";
 *
 * export const Gateway = Cloudflare.AI.Gateway("Gateway", { collectLogs: true });
 *
 * export class Fast extends AI.Model<Fast>()("fast") {}
 *
 * export const FastLive = AICloudflare.Model(Fast, {
 *   model: "@cf/meta/llama-3.3-70b-instruct-fp8-fast",
 *   gateway: Gateway,
 * });
 * ```
 *
 * @layer
 * @provides AI.Model
 * @peer @alchemy.run/cloudflare
 */
export const Model = <Self, E = never, R = never, const Ms extends List = List>(
  model: ModelClass<Self, string, Ms>,
  { gateway, contextWindow, maxTokens, images, ...options }: ModelOptions<E, R>,
) => {
  const harness: HarnessOptions = { contextWindow, maxTokens, images };
  const settled = (client: Pick<Cloudflare.Workers.AIClient, "model">) =>
    withRoundSettings(client.model(options), (settings) =>
      providing(
        Cloudflare.AI.CurrentWorkersAiParameters,
        parametersOf(settings, options.parameters),
      ),
    );
  return gateway === undefined
    ? Layer.unwrap(
        Effect.gen(function* () {
          const ai = yield* Cloudflare.Workers.AI();
          return model.layer(settled(ai), harness);
        }),
      ).pipe(Layer.provide(Cloudflare.Workers.AIBinding))
    : Layer.unwrap(
        Effect.gen(function* () {
          const client = yield* Cloudflare.AI.QueryGateway(yield* gateway);
          return model.layer(settled(client), harness);
        }),
      ).pipe(Layer.provide(Cloudflare.AI.QueryGatewayBinding));
};

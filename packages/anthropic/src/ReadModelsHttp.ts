import * as models from "@distilled.cloud/anthropic/models";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { bindAnthropic } from "./AnthropicBindings.ts";
import { ReadModels, type ModelsClient } from "./ReadModels.ts";

/**
 * HTTP implementation of {@link ReadModels}. Works on any host.
 *
 * ### Provide the layer
 * **Example:** On a Worker
 * ```typescript
 * Effect.gen(function* () {
 *   const models = yield* Anthropic.ReadModels();
 *   // ...
 * }).pipe(Effect.provide(Anthropic.ReadModelsHttp))
 * ```
 *
 * @layer
 * @product Models
 * @provides Anthropic.ReadModels
 */
export const ReadModelsHttp = Layer.succeed(
  ReadModels,
  Effect.fn("Anthropic.ReadModels")(function* () {
    const auth = yield* bindAnthropic;
    const client: ModelsClient = {
      get: (modelId) =>
        auth.authorize(models.getModel({ model_id: modelId })).pipe(
          Effect.map((model): models.ModelInfo | undefined => model),
          Effect.catchTag("NotFound", () => Effect.undefined),
        ),
      list: (options) =>
        auth.authorizeStream(models.listModels.items({ lifecycle__: options?.lifecycle })),
    };
    return client;
  }),
);

/**
 * `AI.Model` Layers on Claude as Vertex AI hosts it.
 *
 * @module
 */
import * as AIPlatform from "@alchemy.run/gcp/AIPlatform";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import type { AnthropicParameters } from "../internal/anthropic.ts";
import { responseOf } from "../internal/hosted.ts";
import { loadAnthropic } from "../internal/loadProvider.ts";
import type { List } from "../Middleware.ts";
import type { ModelClass, ModelOptions as HarnessOptions } from "../Model.ts";

/** Which Claude on Vertex AI answers, from where, and with what parameters. */
export interface AnthropicModelOptions extends HarnessOptions {
  /**
   * The model's id on Vertex AI, e.g. `"claude-opus-5-5"`, or
   * `"claude-haiku-4-5@20251001"` for a model older than Claude 4.6.
   */
  readonly model: string;
  /**
   * Location serving the model: `global` routes to any region with capacity,
   * `us` and `eu` stay in that geography, and a region (e.g. `us-east5`)
   * serves Claude Sonnet 4.6 and older.
   *
   * @default "global"
   */
  readonly location?: string;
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
 * Back a model with a Claude on Google Cloud's Vertex AI, with the parameters
 * of Anthropic's own API: what works on `AIAnthropic.Model` works here. There
 * is no key: the host's service account is granted `roles/aiplatform.user`.
 *
 * Enable the model in Model Garden first, or its calls answer 404.
 *
 * Pi and OpenCode cache their prompts on it by themselves, for five minutes
 * after each use. `cache_control` in `parameters` changes that.
 *
 * **Example:** Claude on Vertex AI
 * ```typescript
 * import * as AI from "@alchemy.run/ai";
 * import * as AIGCP from "@alchemy.run/ai/GCP";
 *
 * export class Smart extends AI.Model<Smart>()("smart") {}
 *
 * export const SmartLive = AIGCP.AnthropicModel(Smart, { model: "claude-opus-5-5" });
 * ```
 *
 * **Example:** In the European Union, caching the prompt for an hour
 * ```typescript
 * import * as AI from "@alchemy.run/ai";
 * import * as AIGCP from "@alchemy.run/ai/GCP";
 *
 * export class Smart extends AI.Model<Smart>()("smart") {}
 *
 * export const SmartLive = AIGCP.AnthropicModel(Smart, {
 *   model: "claude-opus-5-5",
 *   location: "eu",
 *   parameters: { cache_control: { type: "ephemeral", ttl: "1h" } },
 * });
 * ```
 *
 * @layer
 * @provides AI.Model
 * @peer @alchemy.run/gcp
 * @peer @effect/ai-anthropic
 */
export const AnthropicModel = <Self, const Ms extends List = List>(
  model: ModelClass<Self, string, Ms>,
  { model: id, location, parameters, ...harness }: AnthropicModelOptions,
) =>
  Layer.unwrap(
    Effect.gen(function* () {
      const { hostedLanguageModel } = yield* loadAnthropic("AIGCP.AnthropicModel");
      const createMessage = yield* AIPlatform.CreateMessage({ model: id, location });
      const claude = hostedLanguageModel(id, parameters, (request) =>
        Effect.flatMap(createMessage(request), responseOf),
      );
      return model.layer(claude, harness);
    }),
  ).pipe(Layer.provide(AIPlatform.CreateMessageHttp));

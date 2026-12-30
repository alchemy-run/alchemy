/**
 * `AI.Model` Layers on Claude as Amazon Bedrock hosts it, through Anthropic's
 * own Messages API.
 *
 * @module
 */
import * as Bedrock from "@alchemy.run/aws/Bedrock";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import type { AnthropicParameters } from "../internal/anthropic.ts";
import { responseOf } from "../internal/hosted.ts";
import { loadAnthropic } from "../internal/loadProvider.ts";
import type { List } from "../Middleware.ts";
import type { ModelClass, ModelOptions as HarnessOptions } from "../Model.ts";

/** Which Claude on Bedrock answers, and with what parameters. */
export interface AnthropicModelOptions extends HarnessOptions {
  /**
   * The model's id on Bedrock, most often a cross-region inference profile
   * such as `"us.anthropic.claude-sonnet-5-5"`.
   */
  readonly model: string;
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
 * Back a model with a Claude on Amazon Bedrock, with the parameters of
 * Anthropic's own API: what works on `AIAnthropic.Model` works here. There is
 * no key: the host's role is granted `bedrock:InvokeModel` and
 * `bedrock:InvokeModelWithResponseStream` on exactly this model.
 *
 * The model must be enabled for the account in the Bedrock console (Model
 * access). For a model that is not Claude, use `AIAWS.Model`.
 *
 * Pi and OpenCode cache their prompts on it by themselves, for five minutes
 * after each use. `cache_control` in `parameters` changes that.
 *
 * **Example:** Claude on Bedrock
 * ```typescript
 * import * as AI from "@alchemy.run/ai";
 * import * as AIAWS from "@alchemy.run/ai/AWS";
 *
 * export class Smart extends AI.Model<Smart>()("smart") {}
 *
 * export const SmartLive = AIAWS.AnthropicModel(Smart, {
 *   model: "us.anthropic.claude-sonnet-5-5",
 *   contextWindow: 200_000,
 *   images: true,
 * });
 * ```
 *
 * **Example:** Caching the prompt for an hour
 * ```typescript
 * import * as AI from "@alchemy.run/ai";
 * import * as AIAWS from "@alchemy.run/ai/AWS";
 *
 * export class Smart extends AI.Model<Smart>()("smart") {}
 *
 * export const SmartLive = AIAWS.AnthropicModel(Smart, {
 *   model: "us.anthropic.claude-sonnet-5-5",
 *   parameters: { cache_control: { type: "ephemeral", ttl: "1h" } },
 * });
 * ```
 *
 * @layer
 * @provides AI.Model
 * @peer @alchemy.run/aws
 * @peer @effect/ai-anthropic
 */
export const AnthropicModel = <Self, const Ms extends List = List>(
  model: ModelClass<Self, string, Ms>,
  { model: id, parameters, ...harness }: AnthropicModelOptions,
): Layer.Layer<Self> =>
  Layer.unwrap(
    Effect.gen(function* () {
      const { hostedLanguageModel } = yield* loadAnthropic("AIAWS.AnthropicModel");
      const createMessage = yield* Bedrock.CreateMessage(id);
      const claude = hostedLanguageModel(id, parameters, (request) =>
        Effect.flatMap(createMessage(request), responseOf),
      );
      return model.layer(claude, { ...harness, id });
    }),
  ).pipe(Layer.provide(Bedrock.CreateMessageHttp));

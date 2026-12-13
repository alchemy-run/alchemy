import { HarnessError } from "@alchemy.run/ai/Harness";
import type { List } from "@alchemy.run/ai/Middleware";
import type { ModelClass, ModelOptions as HarnessOptions } from "@alchemy.run/ai/Model";
import { LanguageModel } from "effect/ai";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

/** Which of Claude's models runs a session. */
export interface ModelOptions extends Omit<HarnessOptions, "id"> {
  /** The model's id, e.g. `"claude-opus-5-5"`. */
  readonly model: string;
}

/**
 * Back a model with one of Claude's, for processes that run on Claude
 * Managed Agents. Anthropic calls the model itself, so there is no key to
 * give and no `LanguageModel` behind it: on another harness, use
 * `AIAnthropic.Model`, which runs on both.
 *
 * **Example:** A model for Managed Agents
 * ```typescript
 * import * as AI from "@alchemy.run/ai";
 * import * as AnthropicAI from "@alchemy.run/anthropic/AI";
 *
 * export class Smart extends AI.Model<Smart>()("smart") {}
 *
 * export const SmartLive = AnthropicAI.Model(Smart, { model: "claude-opus-5-5" });
 * ```
 *
 * @layer
 * @provides AI.Model
 */
export const Model = <Self, const Ms extends List = List>(
  model: ModelClass<Self, string, Ms>,
  { model: id, ...options }: ModelOptions,
) =>
  model.layer(
    Layer.effect(
      LanguageModel.LanguageModel,
      Effect.die(
        new HarnessError({
          message: `The model ${model.modelName} was given to AnthropicAI.Model, which only runs on Claude Managed Agents. Use AIAnthropic.Model to run it on another harness.`,
        }),
      ),
    ),
    { contextWindow: 200_000, ...options, id },
  );

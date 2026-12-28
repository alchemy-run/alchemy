/**
 * Loads the model behind a cloud's `AnthropicModel` or `OpenAIModel` on
 * demand, so that the cloud's other Layers work without the optional
 * `@effect/ai-anthropic` and `@effect/ai-openai`.
 *
 * @internal
 */
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";

/** A model needs an optional package, which could not be loaded. */
export class ProviderPackageMissing extends Data.TaggedError("ProviderPackageMissing")<{
  readonly message: string;
  readonly cause: unknown;
}> {}

const load =
  <Module>(name: string, module: () => Promise<Module>) =>
  /** What `layer`, such as `AIAWS.AnthropicModel`, is built from. */
  (layer: string): Effect.Effect<Module> =>
    Effect.tryPromise({
      try: module,
      catch: (cause) =>
        new ProviderPackageMissing({
          message: `${layer} could not load ${name}. Install it in the project that declares the model.`,
          cause,
        }),
    }).pipe(Effect.orDie);

export const loadAnthropic = load("@effect/ai-anthropic", () => import("./anthropic.ts"));

export const loadOpenAI = load("@effect/ai-openai", () => import("./openai.ts"));

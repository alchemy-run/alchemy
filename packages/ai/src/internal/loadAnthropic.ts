/**
 * Loads the Claude model behind a cloud's `AnthropicModel` on demand, so that
 * the cloud's other Layers work without the optional `@effect/ai-anthropic`.
 *
 * @internal
 */
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";

/** An `AnthropicModel` needs `@effect/ai-anthropic`, which could not be loaded. */
export class AnthropicPackageMissing extends Data.TaggedError("AnthropicPackageMissing")<{
  readonly message: string;
  readonly cause: unknown;
}> {}

/** What `layer`, such as `AIAWS.AnthropicModel`, is built from. */
export const loadAnthropic = (layer: string) =>
  Effect.tryPromise({
    try: () => import("./anthropic.ts"),
    catch: (cause) =>
      new AnthropicPackageMissing({
        message: `${layer} could not load @effect/ai-anthropic. Install it in the project that declares the model.`,
        cause,
      }),
  }).pipe(Effect.orDie);

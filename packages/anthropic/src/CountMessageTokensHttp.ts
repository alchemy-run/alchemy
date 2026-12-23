import * as messages from "@distilled.cloud/anthropic/messages";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { bindAnthropic } from "./AnthropicBindings.ts";
import { CountMessageTokens, type CountMessageTokensRequest } from "./CountMessageTokens.ts";

/**
 * HTTP implementation of {@link CountMessageTokens}. Works on any host.
 *
 * ### Provide the layer
 * **Example:** On a Worker
 * ```typescript
 * Effect.gen(function* () {
 *   const countTokens = yield* Anthropic.CountMessageTokens();
 *   // ...
 * }).pipe(Effect.provide(Anthropic.CountMessageTokensHttp))
 * ```
 *
 * @layer
 * @product Messages
 * @provides Anthropic.CountMessageTokens
 */
export const CountMessageTokensHttp = Layer.succeed(
  CountMessageTokens,
  Effect.fn("Anthropic.CountMessageTokens")(function* () {
    const auth = yield* bindAnthropic;
    return (request: CountMessageTokensRequest) =>
      auth.authorize(messages.countMessageTokens(request));
  }),
);

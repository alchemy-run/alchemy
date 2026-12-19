import * as messages from "@distilled.cloud/anthropic/messages";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { bindAnthropic } from "./AnthropicBindings.ts";
import { CreateMessage, type CreateMessageRequest } from "./CreateMessage.ts";

/**
 * HTTP implementation of {@link CreateMessage}. Works on any host.
 *
 * ### Provide the layer
 * **Example:** On a Worker
 * ```typescript
 * Effect.gen(function* () {
 *   const createMessage = yield* Anthropic.CreateMessage();
 *   // ...
 * }).pipe(Effect.provide(Anthropic.CreateMessageHttp))
 * ```
 *
 * @layer
 * @product Messages
 * @provides Anthropic.CreateMessage
 */
export const CreateMessageHttp = Layer.succeed(
  CreateMessage,
  Effect.fn("Anthropic.CreateMessage")(function* () {
    const auth = yield* bindAnthropic;
    return (request: CreateMessageRequest) =>
      auth.authorize(messages.createMessage({ ...request, stream: false }));
  }),
);

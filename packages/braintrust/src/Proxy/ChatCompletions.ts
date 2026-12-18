import * as Proxy from "@distilled.cloud/braintrust/proxy";
import * as Binding from "alchemy/Binding";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import type * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { bindBraintrust } from "../BraintrustBindings.ts";

/**
 * Runtime capability to call chat completions through the Braintrust AI Proxy.
 *
 * @binding
 * @product Proxy
 */
export interface ChatCompletions extends Binding.Service<
  ChatCompletions,
  "Braintrust.Proxy.ChatCompletions",
  () => Effect.Effect<
    (
      request: Proxy.ProxyChatCompletionsRequest,
    ) => Effect.Effect<
      Proxy.ProxyChatCompletionsResponse,
      Proxy.ProxyChatCompletionsError | Cause.TimeoutError,
      RuntimeContext
    >
  >
> {}
export const ChatCompletions = Binding.Service<ChatCompletions>("Braintrust.Proxy.ChatCompletions");

export const ChatCompletionsHttp = Layer.effect(
  ChatCompletions,
  Effect.gen(function* () {
    const auth = yield* bindBraintrust;
    return Effect.fn(function* () {
      return (request: Proxy.ProxyChatCompletionsRequest) =>
        auth.authorize(Proxy.proxyChatCompletions(request));
    });
  }),
);

import * as Proxy from "@distilled.cloud/braintrust/proxy";
import * as Binding from "alchemy/Binding";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { bindBraintrust } from "../BraintrustBindings.ts";

/**
 * Runtime capability to call legacy completions through the Braintrust AI Proxy.
 * @binding
 * @product Proxy
 */
export interface Completions extends Binding.Service<
  Completions,
  "Braintrust.Proxy.Completions",
  () => Effect.Effect<
    (
      request: Proxy.ProxycompletionsRequest,
    ) => Effect.Effect<Proxy.ProxycompletionsResponse, Proxy.ProxycompletionsError, RuntimeContext>
  >
> {}
export const Completions = Binding.Service<Completions>("Braintrust.Proxy.Completions");

export const CompletionsHttp = Layer.effect(
  Completions,
  Effect.gen(function* () {
    const auth = yield* bindBraintrust;
    return Effect.fn(function* () {
      return (request: Proxy.ProxycompletionsRequest) =>
        auth.authorize(Proxy.proxycompletions(request));
    });
  }),
);

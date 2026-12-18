import * as Proxy from "@distilled.cloud/braintrust/proxy";
import * as Binding from "alchemy/Binding";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import type * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { bindBraintrust } from "../BraintrustBindings.ts";

/**
 * Runtime capability to call the auto-routing endpoint of the Braintrust AI Proxy.
 *
 * @binding
 * @product Proxy
 */
export interface Auto extends Binding.Service<
  Auto,
  "Braintrust.Proxy.Auto",
  () => Effect.Effect<
    (
      request: Proxy.ProxyAutoRequest,
    ) => Effect.Effect<
      Proxy.ProxyAutoResponse,
      Proxy.ProxyAutoError | Cause.TimeoutError,
      RuntimeContext
    >
  >
> {}
export const Auto = Binding.Service<Auto>("Braintrust.Proxy.Auto");

export const AutoHttp = Layer.effect(
  Auto,
  Effect.gen(function* () {
    const auth = yield* bindBraintrust;
    return Effect.fn(function* () {
      return (request: Proxy.ProxyAutoRequest) => auth.authorize(Proxy.proxyAuto(request));
    });
  }),
);

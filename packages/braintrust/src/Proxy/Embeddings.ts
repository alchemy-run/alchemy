import * as Proxy from "@distilled.cloud/braintrust/proxy";
import * as Binding from "alchemy/Binding";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import type * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { bindBraintrust } from "../BraintrustBindings.ts";

/**
 * Runtime capability to generate embeddings through the Braintrust AI Proxy.
 *
 * @binding
 * @product Proxy
 */
export interface Embeddings extends Binding.Service<
  Embeddings,
  "Braintrust.Proxy.Embeddings",
  () => Effect.Effect<
    (
      request: Proxy.ProxyEmbeddingsRequest,
    ) => Effect.Effect<
      Proxy.ProxyEmbeddingsResponse,
      Proxy.ProxyEmbeddingsError | Cause.TimeoutError,
      RuntimeContext
    >
  >
> {}
export const Embeddings = Binding.Service<Embeddings>("Braintrust.Proxy.Embeddings");

export const EmbeddingsHttp = Layer.effect(
  Embeddings,
  Effect.gen(function* () {
    const auth = yield* bindBraintrust;
    return Effect.fn(function* () {
      return (request: Proxy.ProxyEmbeddingsRequest) =>
        auth.authorize(Proxy.proxyEmbeddings(request));
    });
  }),
);

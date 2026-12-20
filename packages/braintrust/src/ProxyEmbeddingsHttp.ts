import * as proxyApi from "@distilled.cloud/braintrust/proxy";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { makePinnedProxyBinding } from "./internal/ProxyHttp.ts";
import { ProxyEmbeddings, type ProxyEmbeddingsClient } from "./ProxyEmbeddings.ts";

/**
 * HTTP implementation of {@link ProxyEmbeddings}: Braintrust's REST API with
 * the host's own service token. Works on any host.
 *
 * ### Provide the layer
 * **Example:** On a Cloudflare Worker
 * ```typescript
 * import * as Config from "effect/Config";
 *
 * Effect.gen(function* () {
 *   const openai = yield* Braintrust.AiSecret("OpenAI", {
 *     type: "openai",
 *     // No `yield*`, so the key stays in Braintrust, not the Worker.
 *     secret: Config.Redacted("OPENAI_API_KEY"),
 *   });
 *   const embed = yield* Braintrust.ProxyEmbeddings(openai);
 *   // ...
 * }).pipe(Effect.provide(Braintrust.ProxyEmbeddingsHttp))
 * ```
 *
 * @layer
 * @product AiSecret
 * @provides Braintrust.ProxyEmbeddings
 */
export const ProxyEmbeddingsHttp = Layer.succeed(
  ProxyEmbeddings,
  makePinnedProxyBinding(
    "Braintrust.ProxyEmbeddings",
    (auth, endpointName): ProxyEmbeddingsClient =>
      (request) =>
        Effect.flatMap(endpointName, (endpoint_name) =>
          auth.authorize(proxyApi.createProxyEmbedding({ body: request, endpoint_name })),
        ),
  ),
);

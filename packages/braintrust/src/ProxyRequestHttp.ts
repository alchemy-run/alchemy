import * as proxyApi from "@distilled.cloud/braintrust/proxy";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { makePinnedProxyBinding } from "./internal/ProxyHttp.ts";
import { ProxyRequest, type ProxyRequestClient } from "./ProxyRequest.ts";

/**
 * HTTP implementation of {@link ProxyRequest}: Braintrust's REST API with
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
 *   const proxy = yield* Braintrust.ProxyRequest(openai);
 *   // ...
 * }).pipe(Effect.provide(Braintrust.ProxyRequestHttp))
 * ```
 *
 * @layer
 * @product AiSecret
 * @provides Braintrust.ProxyRequest
 */
export const ProxyRequestHttp = Layer.succeed(
  ProxyRequest,
  makePinnedProxyBinding(
    "Braintrust.ProxyRequest",
    (auth, endpointName): ProxyRequestClient =>
      ({ path, ...body }) =>
        Effect.flatMap(endpointName, (endpoint_name) =>
          auth.authorize(proxyApi.createProxyByPath({ path_: path, body, endpoint_name })),
        ),
  ),
);

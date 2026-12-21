import * as proxyApi from "@distilled.cloud/braintrust/proxy";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { makePinnedProxyBinding } from "./internal/ProxyHttp.ts";
import { ProxyCompletions, type ProxyCompletionsClient } from "./ProxyCompletions.ts";

/**
 * HTTP implementation of {@link ProxyCompletions}: Braintrust's REST API
 * with the host's own service token. Works on any host.
 *
 * ### Provide the layer
 * **Example:** On a Cloudflare Worker
 * ```typescript
 * import * as Config from "effect/Config";
 *
 * Effect.gen(function* () {
 *   const together = yield* Braintrust.AiSecret("Together", {
 *     type: "together",
 *     // No `yield*`, so the key stays in Braintrust, not the Worker.
 *     secret: Config.Redacted("TOGETHER_API_KEY"),
 *   });
 *   const complete = yield* Braintrust.ProxyCompletions(together);
 *   // ...
 * }).pipe(Effect.provide(Braintrust.ProxyCompletionsHttp))
 * ```
 *
 * @layer
 * @product AiSecret
 * @provides Braintrust.ProxyCompletions
 */
export const ProxyCompletionsHttp = Layer.succeed(
  ProxyCompletions,
  makePinnedProxyBinding(
    "Braintrust.ProxyCompletions",
    (auth, endpointName): ProxyCompletionsClient =>
      (request) =>
        Effect.flatMap(endpointName, (endpoint_name) =>
          auth.authorize(proxyApi.createProxyCompletion({ body: request, endpoint_name })),
        ),
  ),
);

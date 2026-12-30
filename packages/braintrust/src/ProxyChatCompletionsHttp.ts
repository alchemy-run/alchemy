import * as proxyApi from "@distilled.cloud/braintrust/proxy";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { makePinnedProxyBinding } from "./internal/ProxyHttp.ts";
import { ProxyChatCompletions, type ProxyChatCompletionsClient } from "./ProxyChatCompletions.ts";

/**
 * HTTP implementation of {@link ProxyChatCompletions}: Braintrust's REST API
 * with the host's own service token. Works on any host.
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
 *   const chat = yield* Braintrust.ProxyChatCompletions(openai);
 *   // ...
 * }).pipe(Effect.provide(Braintrust.ProxyChatCompletionsHttp))
 * ```
 *
 * @layer
 * @product AiSecret
 * @provides Braintrust.ProxyChatCompletions
 */
export const ProxyChatCompletionsHttp = Layer.succeed(
  ProxyChatCompletions,
  makePinnedProxyBinding(
    "Braintrust.ProxyChatCompletions",
    (auth, endpointName): ProxyChatCompletionsClient =>
      (request) =>
        Effect.flatMap(endpointName, (endpoint_name) =>
          auth.authorize(proxyApi.createProxyChatCompletion({ body: request, endpoint_name })),
        ),
  ),
);

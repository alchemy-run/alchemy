import * as proxyApi from "@distilled.cloud/braintrust/proxy";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { makePinnedProxyBinding } from "./internal/ProxyHttp.ts";
import { ProxyAuto, type ProxyAutoClient } from "./ProxyAuto.ts";

/**
 * HTTP implementation of {@link ProxyAuto}: Braintrust's REST API with the
 * host's own service token. Works on any host.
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
 *   const call = yield* Braintrust.ProxyAuto(openai);
 *   // ...
 * }).pipe(Effect.provide(Braintrust.ProxyAutoHttp))
 * ```
 *
 * @layer
 * @product AiSecret
 * @provides Braintrust.ProxyAuto
 */
export const ProxyAutoHttp = Layer.succeed(
  ProxyAuto,
  makePinnedProxyBinding(
    "Braintrust.ProxyAuto",
    (auth, endpointName): ProxyAutoClient =>
      (request) =>
        Effect.flatMap(endpointName, (endpoint_name) =>
          auth.authorize(proxyApi.createProxyAuto({ body: request, endpoint_name })),
        ),
  ),
);

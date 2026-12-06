import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { ReadSecretBinding } from "../SecretsStore/ReadSecretBinding.ts";
import { makeCustomHostnameAuth, makeReadCustomHostnamesClient } from "./internal.ts";
import { ReadCustomHostnames } from "./ReadCustomHostnames.ts";

/**
 * Implementation over the Cloudflare API, usable from any Worker. The host
 * gets one account API token granted `SSL and Certificates Read` on the bound
 * zone only, unless the binding passes `token`, a Secrets Store secret
 * holding one; then it reads that secret and the deploy creates no token.
 *
 * @layer
 * @provides Cloudflare.CustomHostname.ReadCustomHostnames
 * @product SSL/TLS
 * @category Networking
 */
export const ReadCustomHostnamesHttp = Layer.effect(
  ReadCustomHostnames,
  Effect.gen(function* () {
    const auth = yield* makeCustomHostnameAuth("SSL and Certificates Read");
    return Effect.fn(function* (zone, options) {
      return makeReadCustomHostnamesClient(yield* auth(zone, options));
    });
  }),
).pipe(Layer.provide(ReadSecretBinding));

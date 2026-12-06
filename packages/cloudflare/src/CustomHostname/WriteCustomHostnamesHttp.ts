import * as customHostnames from "@distilled.cloud/cloudflare/custom-hostnames";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { ReadSecretBinding } from "../SecretsStore/ReadSecretBinding.ts";
import {
  buildSslBody,
  makeCustomHostnameAuth,
  makeReadCustomHostnamesClient,
  narrowHostname,
  toAttributes,
} from "./internal.ts";
import { WriteCustomHostnames } from "./WriteCustomHostnames.ts";

/**
 * Implementation over the Cloudflare API, usable from any Worker. The host
 * gets one account API token granted `SSL and Certificates Write` on the
 * bound zone only, unless the binding passes `token`, a Secrets Store secret
 * holding one; then it reads that secret and the deploy creates no token.
 *
 * @layer
 * @provides Cloudflare.CustomHostname.WriteCustomHostnames
 * @product SSL/TLS
 * @category Networking
 */
export const WriteCustomHostnamesHttp = Layer.effect(
  WriteCustomHostnames,
  Effect.gen(function* () {
    const makeAuth = yield* makeCustomHostnameAuth("SSL and Certificates Write");
    return Effect.fn(function* (zone, options) {
      const auth = yield* makeAuth(zone, options);
      const { authorize, zoneId } = auth;
      return {
        ...makeReadCustomHostnamesClient(auth),
        createCustomHostname: (hostname, createOptions) =>
          authorize(
            Effect.gen(function* () {
              const id = yield* zoneId;
              const created = yield* customHostnames.createCustomHostname({
                zoneId: id,
                hostname,
                ssl: buildSslBody(createOptions?.ssl),
                customMetadata: createOptions?.customMetadata,
                customOriginServer: createOptions?.customOriginServer,
                customOriginSni: createOptions?.customOriginSni,
              });
              return toAttributes(narrowHostname(created), id);
            }),
          ),
        deleteCustomHostname: (customHostnameId) =>
          authorize(
            Effect.gen(function* () {
              yield* customHostnames.deleteCustomHostname({
                zoneId: yield* zoneId,
                customHostnameId,
              });
            }).pipe(Effect.catchTag("CustomHostnameNotFound", () => Effect.void)),
          ),
      };
    });
  }),
).pipe(Layer.provide(ReadSecretBinding));

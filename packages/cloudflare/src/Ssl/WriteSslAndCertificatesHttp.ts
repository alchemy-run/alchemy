import * as customHostnames from "@distilled.cloud/cloudflare/custom-hostnames";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { buildSslBody, narrowHostname, toAttributes } from "../CustomHostname/internal.ts";
import { ReadSecretBinding } from "../SecretsStore/ReadSecretBinding.ts";
import { makeReadSslAndCertificatesClient, makeSslAndCertificatesAuth } from "./internal.ts";
import { WriteSslAndCertificates } from "./WriteSslAndCertificates.ts";

/**
 * Implementation over the Cloudflare API, usable from any Worker. The host
 * gets one account API token granted `SSL and Certificates Write` on the
 * bound zone only, unless the binding passes `token`, a Secrets Store secret
 * holding one; then it reads that secret and the deploy creates no token.
 *
 * @layer
 * @provides Cloudflare.Ssl.WriteSslAndCertificates
 * @product SSL/TLS
 * @category Networking
 */
export const WriteSslAndCertificatesHttp = Layer.effect(
  WriteSslAndCertificates,
  Effect.gen(function* () {
    const makeAuth = yield* makeSslAndCertificatesAuth("SSL and Certificates Write");
    return Effect.fn(function* (zone, options) {
      const auth = yield* makeAuth(zone, options);
      const { authorize, zoneId } = auth;
      return {
        ...makeReadSslAndCertificatesClient(auth),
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

import type * as customHostnames from "@distilled.cloud/cloudflare/custom-hostnames";
import * as Binding from "alchemy/Binding";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import type * as Effect from "effect/Effect";
import type { Attributes, Props } from "../CustomHostname/CustomHostname.ts";
import type { SecretError } from "../SecretsStore/ReadSecret.ts";
import type { Zone } from "../Zone/Zone.ts";
import type {
  SslAndCertificatesTokenOptions,
  ReadSslAndCertificatesClient,
} from "./ReadSslAndCertificates.ts";

/**
 * Options for {@link WriteSslAndCertificatesClient.createCustomHostname}: the
 * `CustomHostname` resource's own props, with its defaults (`ssl` is
 * `{ method: "txt", type: "dv" }`).
 */
export type CreateCustomHostnameOptions = Pick<
  Props,
  "ssl" | "customMetadata" | "customOriginServer" | "customOriginSni"
>;

/**
 * The zone's operations `SSL and Certificates Write` allows. It also allows
 * every read `SSL and Certificates Read` does, so the client has
 * {@link ReadSslAndCertificatesClient}'s members too.
 */
export interface WriteSslAndCertificatesClient extends ReadSslAndCertificatesClient {
  /**
   * Add a custom hostname to the zone and request its certificate. A
   * hostname the zone already has fails with `CustomHostnameAlreadyExists`;
   * one Cloudflare refuses (`example.com`, a reserved TLD) with
   * `InvalidCustomHostname`.
   */
  createCustomHostname(
    hostname: string,
    options?: CreateCustomHostnameOptions,
  ): Effect.Effect<
    Attributes,
    customHostnames.CreateCustomHostnameError | SecretError,
    RuntimeContext
  >;
  /**
   * Delete a custom hostname and revoke its certificates. Deleting a missing
   * hostname succeeds.
   */
  deleteCustomHostname(
    customHostnameId: string,
  ): Effect.Effect<void, customHostnames.DeleteCustomHostnameError | SecretError, RuntimeContext>;
}

/**
 * Change a zone's SSL and certificates at runtime, such as adding a
 * customer's own domain to the platform's zone as a custom hostname
 * (Cloudflare for SaaS). Grants the `SSL and Certificates Write` permission
 * group on the bound zone and nothing more.
 *
 * The group covers all of the zone's SSL and certificates, so the token can
 * change any custom hostname on the zone, not only those the Worker added.
 *
 * A custom hostname becomes active only on a zone with a fallback origin
 * (`Cloudflare.CustomHostname.FallbackOrigin`). Its certificate becomes
 * active once every record in `validationRecords` is in the hostname's DNS.
 *
 * ### Add a custom hostname per tenant
 * **Example:** Add a tenant's domain from a Worker
 * ```typescript
 * Effect.gen(function* () {
 *   const ssl = yield* Cloudflare.Ssl.WriteSslAndCertificates(zone);
 *   return {
 *     fetch: Effect.gen(function* () {
 *       const added = yield* ssl.createCustomHostname("shop.acme.com");
 *       // the tenant adds added.validationRecords and a CNAME to the zone
 *       return yield* HttpServerResponse.json(added);
 *     }),
 *   };
 * }).pipe(Effect.provide(Cloudflare.Ssl.WriteSslAndCertificatesHttp));
 * ```
 *
 * ### Use a token made outside the stack
 * **Example:** Read the token from the Secrets Store
 * ```typescript
 * const token = Cloudflare.SecretsStore.Secret.lookup({ storeId, name: "SSL_TOKEN" });
 * const ssl = yield* Cloudflare.Ssl.WriteSslAndCertificates(zone, { token });
 * ```
 *
 * @binding
 * @product SSL/TLS
 * @category Networking
 */
export interface WriteSslAndCertificates extends Binding.Service<
  WriteSslAndCertificates,
  "Cloudflare.Ssl.WriteSslAndCertificates",
  (
    zone: Zone,
    options?: SslAndCertificatesTokenOptions,
  ) => Effect.Effect<WriteSslAndCertificatesClient>
> {}

export const WriteSslAndCertificates = Binding.Service<WriteSslAndCertificates>(
  "Cloudflare.Ssl.WriteSslAndCertificates",
);

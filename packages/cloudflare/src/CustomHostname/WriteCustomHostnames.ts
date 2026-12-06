import type * as customHostnames from "@distilled.cloud/cloudflare/custom-hostnames";
import * as Binding from "alchemy/Binding";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import type * as Effect from "effect/Effect";
import type { SecretError } from "../SecretsStore/ReadSecret.ts";
import type { Zone } from "../Zone/Zone.ts";
import type { Attributes, Props } from "./CustomHostname.ts";
import type {
  CustomHostnameTokenOptions,
  ReadCustomHostnamesClient,
} from "./ReadCustomHostnames.ts";

/**
 * Options for {@link WriteCustomHostnamesClient.createCustomHostname}: the
 * `CustomHostname` resource's own props, with its defaults (`ssl` is
 * `{ method: "txt", type: "dv" }`).
 */
export type CreateCustomHostnameOptions = Pick<
  Props,
  "ssl" | "customMetadata" | "customOriginServer" | "customOriginSni"
>;

/**
 * The zone-level custom-hostname operations `SSL and Certificates Write`
 * allows, with {@link ReadCustomHostnamesClient}'s reads.
 */
export interface WriteCustomHostnamesClient extends ReadCustomHostnamesClient {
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
 * Add and delete a zone's custom hostnames (Cloudflare for SaaS) at runtime,
 * for example a customer's own domain on the platform's zone. Grants the
 * `SSL and Certificates Write` permission group on the bound zone and
 * nothing more.
 *
 * A hostname becomes active only on a zone with a fallback origin
 * (`Cloudflare.CustomHostname.FallbackOrigin`). Its certificate becomes
 * active once every record in `validationRecords` is in the hostname's DNS.
 *
 * ### Custom hostname per tenant
 * **Example:** Add a tenant's domain from a Worker
 * ```typescript
 * Effect.gen(function* () {
 *   const hostnames = yield* Cloudflare.CustomHostname.WriteCustomHostnames(zone);
 *   return {
 *     fetch: Effect.gen(function* () {
 *       const added = yield* hostnames.createCustomHostname("shop.acme.com");
 *       // the tenant adds added.validationRecords and a CNAME to the zone
 *       return yield* HttpServerResponse.json(added);
 *     }),
 *   };
 * }).pipe(Effect.provide(Cloudflare.CustomHostname.WriteCustomHostnamesHttp));
 * ```
 *
 * @binding
 * @product SSL/TLS
 * @category Networking
 */
export interface WriteCustomHostnames extends Binding.Service<
  WriteCustomHostnames,
  "Cloudflare.CustomHostname.WriteCustomHostnames",
  (zone: Zone, options?: CustomHostnameTokenOptions) => Effect.Effect<WriteCustomHostnamesClient>
> {}

export const WriteCustomHostnames = Binding.Service<WriteCustomHostnames>(
  "Cloudflare.CustomHostname.WriteCustomHostnames",
);

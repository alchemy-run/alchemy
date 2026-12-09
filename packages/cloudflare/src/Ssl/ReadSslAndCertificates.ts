import type * as customHostnames from "@distilled.cloud/cloudflare/custom-hostnames";
import * as Binding from "alchemy/Binding";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import type * as Effect from "effect/Effect";
import type { Attributes } from "../CustomHostname/CustomHostname.ts";
import type { SecretError } from "../SecretsStore/ReadSecret.ts";
import type { Secret } from "../SecretsStore/Secret.ts";
import type { Zone } from "../Zone/Zone.ts";

/** Options shared by the `SSL and Certificates` bindings. */
export interface SslAndCertificatesTokenOptions {
  /**
   * A Secrets Store secret holding an API token with the binding's
   * permission group on the zone. Bind one made outside the stack with
   * `Cloudflare.SecretsStore.Secret.lookup`: its value never leaves
   * Cloudflare, and the deploy creates no token.
   *
   * Without it, the deploy creates an account API token for the Worker,
   * granted on the bound zone only, which needs a deploy credential that can
   * create API tokens, and keeps the token's value in the stack's state.
   */
  token?: Secret;
}

/** The zone's reads `SSL and Certificates Read` allows. */
export interface ReadSslAndCertificatesClient {
  /**
   * Read a custom hostname by id: its status, its certificate's status and
   * the records that validate it, as the `CustomHostname` resource's
   * attributes; `undefined` when the zone has none with that id.
   */
  getCustomHostname(
    customHostnameId: string,
  ): Effect.Effect<
    Attributes | undefined,
    customHostnames.GetCustomHostnameError | SecretError,
    RuntimeContext
  >;
  /**
   * List the zone's custom hostnames, every page. `hostname` keeps the one
   * with that name, in any case (Cloudflare stores it lowercased).
   */
  listCustomHostnames(options?: {
    hostname?: string;
  }): Effect.Effect<
    Attributes[],
    customHostnames.ListCustomHostnamesError | SecretError,
    RuntimeContext
  >;
}

/**
 * Read a zone's SSL and certificates at runtime, such as a custom hostname's
 * status (Cloudflare for SaaS) while its owner adds the validation records.
 * Grants the `SSL and Certificates Read` permission group on the bound zone
 * and nothing more.
 *
 * ### Read a custom hostname's status
 * **Example:** Read a custom hostname from a Worker
 * ```typescript
 * Effect.gen(function* () {
 *   const ssl = yield* Cloudflare.Ssl.ReadSslAndCertificates(zone);
 *   return {
 *     fetch: Effect.gen(function* () {
 *       const [found] = yield* ssl.listCustomHostnames({ hostname: "shop.acme.com" });
 *       return yield* HttpServerResponse.json({ status: found?.status });
 *     }),
 *   };
 * }).pipe(Effect.provide(Cloudflare.Ssl.ReadSslAndCertificatesHttp));
 * ```
 *
 * @binding
 * @product SSL/TLS
 * @category Networking
 */
export interface ReadSslAndCertificates extends Binding.Service<
  ReadSslAndCertificates,
  "Cloudflare.Ssl.ReadSslAndCertificates",
  (
    zone: Zone,
    options?: SslAndCertificatesTokenOptions,
  ) => Effect.Effect<ReadSslAndCertificatesClient>
> {}

export const ReadSslAndCertificates = Binding.Service<ReadSslAndCertificates>(
  "Cloudflare.Ssl.ReadSslAndCertificates",
);

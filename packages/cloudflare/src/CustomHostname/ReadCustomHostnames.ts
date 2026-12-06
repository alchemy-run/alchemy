import type * as customHostnames from "@distilled.cloud/cloudflare/custom-hostnames";
import * as Binding from "alchemy/Binding";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import type * as Effect from "effect/Effect";
import type { SecretError } from "../SecretsStore/ReadSecret.ts";
import type { Secret } from "../SecretsStore/Secret.ts";
import type { Zone } from "../Zone/Zone.ts";
import type { Attributes } from "./CustomHostname.ts";

/** Options shared by the custom-hostname bindings. */
export interface CustomHostnameTokenOptions {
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

export interface ReadCustomHostnamesClient {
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
 * Read a zone's custom hostnames (Cloudflare for SaaS) at runtime, such as a
 * hostname's status while its owner adds the validation records. Grants the
 * `SSL and Certificates Read` permission group on the bound zone and nothing
 * more.
 *
 * ### Poll a hostname until it is active
 * **Example:** Read a custom hostname from a Worker
 * ```typescript
 * Effect.gen(function* () {
 *   const hostnames = yield* Cloudflare.CustomHostname.ReadCustomHostnames(zone);
 *   return {
 *     fetch: Effect.gen(function* () {
 *       const [found] = yield* hostnames.listCustomHostnames({ hostname: "shop.acme.com" });
 *       return yield* HttpServerResponse.json({ status: found?.status });
 *     }),
 *   };
 * }).pipe(Effect.provide(Cloudflare.CustomHostname.ReadCustomHostnamesHttp));
 * ```
 *
 * @binding
 * @product SSL/TLS
 * @category Networking
 */
export interface ReadCustomHostnames extends Binding.Service<
  ReadCustomHostnames,
  "Cloudflare.CustomHostname.ReadCustomHostnames",
  (zone: Zone, options?: CustomHostnameTokenOptions) => Effect.Effect<ReadCustomHostnamesClient>
> {}

export const ReadCustomHostnames = Binding.Service<ReadCustomHostnames>(
  "Cloudflare.CustomHostname.ReadCustomHostnames",
);

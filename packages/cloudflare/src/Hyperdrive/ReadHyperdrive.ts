import type * as hyperdrive from "@distilled.cloud/cloudflare/hyperdrive";
import * as Binding from "alchemy/Binding";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import type * as Effect from "effect/Effect";
import type { SecretError } from "../SecretsStore/ReadSecret.ts";
import type { Secret } from "../SecretsStore/Secret.ts";

/**
 * A Hyperdrive configuration on the account, as the Hyperdrive API lists it.
 * The API never returns the origin's password.
 */
export interface HyperdriveConfigInfo {
  /** The configuration's id. A script binds it by this. */
  id: string;
  /** The configuration's name. */
  name: string;
  /** When the configuration was made, as an ISO 8601 timestamp. */
  createdOn: string;
}

/** Options shared by the account-level Hyperdrive bindings. */
export interface HyperdriveTokenOptions {
  /**
   * A Secrets Store secret holding an API token with the binding's
   * permission group on the account. Bind one made outside the stack with
   * `Cloudflare.SecretsStore.Secret.lookup`: its value never leaves
   * Cloudflare, and the deploy creates no token.
   *
   * Without it, the deploy creates an account API token for the Worker,
   * which needs a deploy credential that can create API tokens, and keeps
   * the token's value in the stack's state.
   */
  token?: Secret;
}

/** The account-level configuration reads `Hyperdrive Read` allows. */
export interface ReadHyperdriveClient {
  /** Read a configuration by id; `undefined` when the account has none with that id. */
  getConfig(
    configId: string,
  ): Effect.Effect<
    HyperdriveConfigInfo | undefined,
    hyperdrive.GetConfigError | SecretError,
    RuntimeContext
  >;
  /** List the account's configurations. */
  listConfigs(): Effect.Effect<
    HyperdriveConfigInfo[],
    hyperdrive.ListConfigsError | SecretError,
    RuntimeContext
  >;
}

/**
 * Read the account's Hyperdrive configurations (ids, names) at runtime, never
 * their origins' passwords. Grants the `Hyperdrive Read` permission group on
 * the account and nothing more.
 *
 * ### Find a configuration by name
 * **Example:** List the account's Hyperdrive configurations from a Worker
 * ```typescript
 * Effect.gen(function* () {
 *   const hyperdrive = yield* Cloudflare.Hyperdrive.ReadHyperdrive();
 *   return {
 *     fetch: Effect.gen(function* () {
 *       const all = yield* hyperdrive.listConfigs();
 *       return yield* HttpServerResponse.json(all.filter((c) => c.name.startsWith("tenant-")));
 *     }),
 *   };
 * }).pipe(Effect.provide(Cloudflare.Hyperdrive.ReadHyperdriveHttp));
 * ```
 *
 * @binding
 * @product Hyperdrive
 * @category Storage & Databases
 */
export interface ReadHyperdrive extends Binding.Service<
  ReadHyperdrive,
  "Cloudflare.Hyperdrive.ReadHyperdrive",
  (options?: HyperdriveTokenOptions) => Effect.Effect<ReadHyperdriveClient>
> {}

export const ReadHyperdrive = Binding.Service<ReadHyperdrive>(
  "Cloudflare.Hyperdrive.ReadHyperdrive",
);

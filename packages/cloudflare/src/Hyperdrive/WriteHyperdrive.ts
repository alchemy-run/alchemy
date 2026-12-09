import type * as hyperdrive from "@distilled.cloud/cloudflare/hyperdrive";
import * as Binding from "alchemy/Binding";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import type * as Effect from "effect/Effect";
import type { SecretError } from "../SecretsStore/ReadSecret.ts";
import type { PublicOrigin } from "./Connection.ts";
import type {
  HyperdriveConfigInfo,
  HyperdriveTokenOptions,
  ReadHyperdriveClient,
} from "./ReadHyperdrive.ts";

/**
 * The account-level configuration operations `Hyperdrive Write` allows, with
 * {@link ReadHyperdriveClient}'s reads.
 */
export interface WriteHyperdriveClient extends ReadHyperdriveClient {
  /**
   * Make a configuration for a public database. Cloudflare connects to the
   * origin first: one it can't reach fails with `HyperdriveOriginUnavailable`,
   * and a name already taken with `HyperdriveConfigAlreadyExists`.
   */
  createConfig(
    name: string,
    origin: PublicOrigin,
  ): Effect.Effect<
    HyperdriveConfigInfo,
    hyperdrive.CreateConfigError | SecretError,
    RuntimeContext
  >;
  /** Delete a configuration. Deleting a missing configuration succeeds. */
  deleteConfig(
    configId: string,
  ): Effect.Effect<void, hyperdrive.DeleteConfigError | SecretError, RuntimeContext>;
}

/**
 * Make and delete the account's Hyperdrive configurations at runtime, for
 * example one per customer database. Grants the `Hyperdrive Write`
 * permission group on the account and nothing more.
 *
 * Cloudflare scopes the group to the whole account, so the token can change
 * any configuration on it. To only list configurations, use `ReadHyperdrive`.
 *
 * ### Connect a database at runtime
 * **Example:** Make a configuration for a customer's Postgres
 * ```typescript
 * Effect.gen(function* () {
 *   const hyperdrive = yield* Cloudflare.Hyperdrive.WriteHyperdrive();
 *   return {
 *     fetch: Effect.gen(function* () {
 *       const config = yield* hyperdrive.createConfig("tenant-acme", {
 *         scheme: "postgres",
 *         host: "db.acme.example",
 *         database: "app",
 *         user: "app",
 *         password: Redacted.make(password),
 *       });
 *       return HttpServerResponse.text(config.id);
 *     }),
 *   };
 * }).pipe(Effect.provide(Cloudflare.Hyperdrive.WriteHyperdriveHttp));
 * ```
 *
 * @binding
 * @product Hyperdrive
 * @category Storage & Databases
 */
export interface WriteHyperdrive extends Binding.Service<
  WriteHyperdrive,
  "Cloudflare.Hyperdrive.WriteHyperdrive",
  (options?: HyperdriveTokenOptions) => Effect.Effect<WriteHyperdriveClient>
> {}

export const WriteHyperdrive = Binding.Service<WriteHyperdrive>(
  "Cloudflare.Hyperdrive.WriteHyperdrive",
);

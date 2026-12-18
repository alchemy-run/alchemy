import type * as vaults from "@distilled.cloud/anthropic/unstable/beta_vaults";
import * as Binding from "alchemy/Binding";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import type * as Effect from "effect/Effect";
import type * as Stream from "effect/Stream";
import type { VaultCredentialsClient, VaultInfo } from "./internal/VaultClient.ts";

export type { VaultInfo } from "./internal/VaultClient.ts";

/** What to create a vault with. */
export interface CreateVaultOptions {
  /** Human-readable name, 1-255 characters. */
  display_name: string;
  /**
   * Your own key-value metadata. The host's `alchemy::*` tags are added on
   * top, so at most 13 pairs.
   */
  metadata?: Record<string, string>;
}

/** What to change on a vault. A field left out is unchanged. */
export type UpdateVaultOptions = Pick<vaults.UpdateVaultRequest, "display_name" | "metadata">;

/** Create a vault per end user, and manage it and its credentials. */
export interface VaultsClient {
  /** Creates a vault. */
  create(
    options: CreateVaultOptions,
  ): Effect.Effect<VaultInfo, vaults.CreateVaultError, RuntimeContext>;
  /** The vault with this id (`vlt_…`), or `undefined`. */
  get(vaultId: string): Effect.Effect<VaultInfo | undefined, vaults.GetVaultError, RuntimeContext>;
  /** The vaults this host created, read page by page as the stream is pulled. */
  list(): Stream.Stream<VaultInfo, vaults.ListVaultsError, RuntimeContext>;
  /** Renames a vault or patches its metadata; a `null` metadata value removes a key. */
  update(
    vaultId: string,
    options: UpdateVaultOptions,
  ): Effect.Effect<VaultInfo, vaults.UpdateVaultError, RuntimeContext>;
  /** The credentials of one vault. */
  credentials(vaultId: string): VaultCredentialsClient;
  /** Archives a vault: its credentials' secrets are purged, and its record stays for audit. */
  archive(vaultId: string): Effect.Effect<VaultInfo, vaults.ArchiveVaultError, RuntimeContext>;
  /** Deletes a vault and its credentials. Deleting one that is gone succeeds. */
  delete(vaultId: string): Effect.Effect<void, vaults.DeleteVaultError, RuntimeContext>;
}

/**
 * Create vaults from your own code: one per end user, holding the
 * credentials that user's sessions authenticate to MCP servers with.
 *
 * Create the vault when a user connects their first service, add a
 * credential per service, and pass the vault's id as `vault_ids` when you
 * start that user's session. The agent never sees a secret; the platform
 * substitutes it at egress.
 *
 * Vaults created at run time are tagged with the stack, stage and host
 * (`alchemy::stack`, `alchemy::stage`, `alchemy::id` in their metadata) and
 * are not deleted when the stack is destroyed. `list()` returns the ones
 * this host created. Delete a user's vault when you delete the user.
 *
 * The host calls the API with the deploying stack's API key, bound into it
 * as a secret: Claude API keys have no scopes and cannot be created through
 * the API, so there is no narrower credential to give it.
 *
 * ### Creating a vault per user
 * **Example:** A vault with the user's first credential
 * ```typescript
 * export default class Api extends Cloudflare.Worker<Api>()(
 *   "Api",
 *   { main: import.meta.url },
 *   Effect.gen(function* () {
 *     const vaults = yield* Anthropic.CreateVault();
 *     return {
 *       fetch: Effect.gen(function* () {
 *         const request = yield* HttpServerRequest;
 *         const { user, accessToken } = (yield* request.json) as {
 *           user: { id: string; name: string };
 *           accessToken: string;
 *         };
 *         const vault = yield* vaults.create({
 *           display_name: user.name,
 *           metadata: { external_user_id: user.id },
 *         });
 *         yield* vaults.credentials(vault.id).create({
 *           auth: {
 *             type: "static_bearer",
 *             mcp_server_url: "https://mcp.linear.app/mcp",
 *             token: Redacted.make(accessToken),
 *           },
 *         });
 *         return yield* HttpServerResponse.json({ vaultId: vault.id });
 *       }).pipe(Effect.orDie),
 *     };
 *   }).pipe(Effect.provide(Anthropic.CreateVaultHttp)),
 * ) {}
 * ```
 *
 * ### Starting a session with a user's vault
 * **Example:** Pass the vault to the session
 * ```typescript
 * const session = yield* sessions.create({ vault_ids: [vault.id] });
 * ```
 *
 * ### Deleting a user's vault
 * **Example:** Remove the vault and every credential in it
 * ```typescript
 * yield* vaults.delete(vault.id);
 * ```
 *
 * @binding
 * @product Vault
 */
export interface CreateVault extends Binding.Service<
  CreateVault,
  "Anthropic.CreateVault",
  () => Effect.Effect<VaultsClient>
> {}

export const CreateVault = Binding.Service<CreateVault>("Anthropic.CreateVault");

/**
 * The runtime clients behind the vault bindings, over the distilled vault
 * operations.
 */
import * as vaults from "@distilled.cloud/anthropic/unstable/beta_vaults";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import type { AnthropicAuth } from "../AnthropicBindings.ts";
import { MANAGED_AGENTS_BETA } from "./Ownership.ts";

/** A vault as the API reports it. */
export type VaultInfo = vaults.BetaManagedAgentsVault;
/** A credential as the API reports it. Its secret is never returned. */
export type VaultCredentialInfo = vaults.BetaManagedAgentsCredential;
/** What a credential authenticates to, and with what secret. */
export type VaultCredentialSecret = vaults.BetaManagedAgentsCredentialCreateAuth;

/** What to create a credential with. */
export interface CreateVaultCredentialOptions {
  /** What the credential authenticates to, and its secret. */
  auth: VaultCredentialSecret;
  /** A label shown in the Console. */
  display_name?: string;
  /** Your own key-value metadata. */
  metadata?: Record<string, string>;
}

/** What to change on a credential. A field left out is unchanged. */
export type UpdateVaultCredentialOptions = Pick<
  vaults.UpdateCredentialRequest,
  "auth" | "display_name" | "metadata"
>;

/** Manage the credentials in one vault. */
export interface VaultCredentialsClient {
  /** Adds a credential. A vault holds one active credential per MCP server URL. */
  create(
    options: CreateVaultCredentialOptions,
  ): Effect.Effect<VaultCredentialInfo, vaults.CreateCredentialError, RuntimeContext>;
  /** The credential with this id (`vcrd_…`), or `undefined`. */
  get(
    credentialId: string,
  ): Effect.Effect<VaultCredentialInfo | undefined, vaults.GetCredentialError, RuntimeContext>;
  /** The vault's active credentials, read page by page as the stream is pulled. */
  list(): Stream.Stream<VaultCredentialInfo, vaults.ListCredentialsError, RuntimeContext>;
  /** Changes a credential: rotate its secret, rename it, or patch its metadata. */
  update(
    credentialId: string,
    options: UpdateVaultCredentialOptions,
  ): Effect.Effect<VaultCredentialInfo, vaults.UpdateCredentialError, RuntimeContext>;
  /** Checks that a credential still authenticates to its MCP server. */
  validate(
    credentialId: string,
  ): Effect.Effect<
    vaults.BetaManagedAgentsCredentialValidation,
    vaults.ValidateCredentialError,
    RuntimeContext
  >;
  /** Archives a credential: its secret is purged, and its record stays for audit. */
  archive(
    credentialId: string,
  ): Effect.Effect<VaultCredentialInfo, vaults.ArchiveCredentialError, RuntimeContext>;
  /** Deletes a credential. Deleting one that is gone succeeds. */
  delete(credentialId: string): Effect.Effect<void, vaults.DeleteCredentialError, RuntimeContext>;
}

export const makeVaultCredentialsClient = (
  auth: AnthropicAuth,
  vaultId: Effect.Effect<string>,
): VaultCredentialsClient => {
  const withVault = <A, E>(
    run: (vault_id: string) => Effect.Effect<A, E, RuntimeContext>,
  ): Effect.Effect<A, E, RuntimeContext> => Effect.flatMap(vaultId, run);
  return {
    create: (options) =>
      withVault((vault_id) =>
        auth.authorize(
          vaults.createCredential({ ...options, vault_id, anthropicBeta: MANAGED_AGENTS_BETA }),
        ),
      ),
    get: (credentialId) =>
      withVault((vault_id) =>
        auth
          .authorize(
            vaults.getCredential({
              vault_id,
              credential_id: credentialId,
              anthropicBeta: MANAGED_AGENTS_BETA,
            }),
          )
          .pipe(
            Effect.map((credential): VaultCredentialInfo | undefined => credential),
            Effect.catchTag("NotFound", () => Effect.undefined),
          ),
      ),
    list: () =>
      Stream.unwrap(
        Effect.map(vaultId, (vault_id) =>
          auth.authorizeStream(
            vaults.listCredentials.items({ vault_id, anthropicBeta: MANAGED_AGENTS_BETA }),
          ),
        ),
      ),
    update: (credentialId, options) =>
      withVault((vault_id) =>
        auth.authorize(
          vaults.updateCredential({
            ...options,
            vault_id,
            credential_id: credentialId,
            anthropicBeta: MANAGED_AGENTS_BETA,
          }),
        ),
      ),
    validate: (credentialId) =>
      withVault((vault_id) =>
        auth.authorize(
          vaults.validateCredential({
            vault_id,
            credential_id: credentialId,
            anthropicBeta: MANAGED_AGENTS_BETA,
          }),
        ),
      ),
    archive: (credentialId) =>
      withVault((vault_id) =>
        auth.authorize(
          vaults.archiveCredential({
            vault_id,
            credential_id: credentialId,
            anthropicBeta: MANAGED_AGENTS_BETA,
          }),
        ),
      ),
    delete: (credentialId) =>
      withVault((vault_id) =>
        auth
          .authorize(
            vaults.deleteCredential({
              vault_id,
              credential_id: credentialId,
              anthropicBeta: MANAGED_AGENTS_BETA,
            }),
          )
          .pipe(
            Effect.asVoid,
            Effect.catchTag("NotFound", () => Effect.void),
          ),
      ),
  };
};

import * as vaults from "@distilled.cloud/anthropic/unstable/beta_vaults";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import { bindAnthropic, bindOwnerTags } from "./AnthropicBindings.ts";
import { CreateVault, type VaultsClient } from "./CreateVault.ts";
import { MANAGED_AGENTS_BETA } from "./internal/Ownership.ts";
import { makeVaultCredentialsClient } from "./internal/VaultClient.ts";

/**
 * HTTP implementation of {@link CreateVault}. Works on any host.
 *
 * ### Provide the layer
 * **Example:** On a Worker
 * ```typescript
 * Effect.gen(function* () {
 *   const vaults = yield* Anthropic.CreateVault();
 *   // ...
 * }).pipe(Effect.provide(Anthropic.CreateVaultHttp))
 * ```
 *
 * @layer
 * @product Vault
 * @provides Anthropic.CreateVault
 */
export const CreateVaultHttp = Layer.succeed(
  CreateVault,
  Effect.fn("Anthropic.CreateVault")(function* () {
    const auth = yield* bindAnthropic;
    const owner = yield* bindOwnerTags;
    const client: VaultsClient = {
      create: Effect.fn("Anthropic.CreateVault.create")(function* (options) {
        return yield* auth.authorize(
          vaults.createVault({
            display_name: options.display_name,
            metadata: { ...options.metadata, ...(yield* owner) },
            anthropicBeta: MANAGED_AGENTS_BETA,
          }),
        );
      }),
      get: (vaultId) =>
        auth
          .authorize(vaults.getVault({ vault_id: vaultId, anthropicBeta: MANAGED_AGENTS_BETA }))
          .pipe(
            Effect.map((vault): vaults.BetaManagedAgentsVault | undefined => vault),
            Effect.catchTag("NotFound", () => Effect.undefined),
          ),
      list: () =>
        Stream.unwrap(
          Effect.map(owner, (tags) => {
            const owned = Object.entries(tags);
            return auth
              .authorizeStream(vaults.listVaults.items({ anthropicBeta: MANAGED_AGENTS_BETA }))
              .pipe(
                Stream.filter((vault) =>
                  owned.every(([key, value]) => vault.metadata[key] === value),
                ),
              );
          }),
        ),
      update: (vaultId, options) =>
        auth.authorize(
          vaults.updateVault({
            ...options,
            vault_id: vaultId,
            anthropicBeta: MANAGED_AGENTS_BETA,
          }),
        ),
      credentials: (vaultId) => makeVaultCredentialsClient(auth, Effect.succeed(vaultId)),
      archive: (vaultId) =>
        auth.authorize(
          vaults.archiveVault({ vault_id: vaultId, anthropicBeta: MANAGED_AGENTS_BETA }),
        ),
      delete: (vaultId) =>
        auth
          .authorize(vaults.deleteVault({ vault_id: vaultId, anthropicBeta: MANAGED_AGENTS_BETA }))
          .pipe(
            Effect.asVoid,
            Effect.catchTag("NotFound", () => Effect.void),
          ),
    };
    return client;
  }),
);

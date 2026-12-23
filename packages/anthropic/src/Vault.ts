import * as vaults from "@distilled.cloud/anthropic/unstable/beta_vaults";
import { Unowned } from "alchemy/AdoptPolicy";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import {
  findOwned,
  hasAnyAlchemyMetadata,
  hasOwnershipMetadata,
  MANAGED_AGENTS_BETA,
  metadataPatch,
  ownershipMetadata,
  physicalName,
  userMetadata,
} from "./internal/Ownership.ts";
import type { Providers } from "./Providers.ts";

export interface VaultProps {
  /**
   * Human-readable name, 1-255 characters. If omitted, a unique name is
   * generated from the stack, stage and logical ID. Renaming updates the
   * vault in place.
   */
  name?: string;
  /**
   * Your own key-value metadata. Alchemy adds four keys of its own, so at
   * most 12 pairs; keys up to 64 characters, values up to 512.
   */
  metadata?: Record<string, string>;
}

export interface VaultAttributes {
  /** The vault's id (`vlt_…`). Pass it as a session's `vault_ids`. */
  vaultId: string;
  /** The vault's display name. */
  name: string;
  /** Your metadata, without Alchemy's ownership stamp. */
  metadata: Record<string, string>;
  /** When the vault was created, RFC 3339. */
  createdAt: string;
}

/** Props for {@link Vault.lookup}: find a vault this stack doesn't manage by its id. */
export interface VaultLookup {
  /** The vault's id (`vlt_…`). */
  vaultId: string;
}

export interface Vault extends Resource<
  "Anthropic.Vault",
  VaultProps,
  VaultAttributes,
  never,
  Providers,
  VaultLookup
> {}

/**
 * A Claude Managed Agents vault: a named set of credentials that sessions
 * use to authenticate to MCP servers and outbound APIs. The agent never sees
 * a credential's secret; the platform substitutes it at egress.
 *
 * A vault usually holds one end user's credentials. Create one per user, add
 * a {@link VaultCredential} for each service, and pass the vault's id when
 * you start that user's session.
 *
 * Alchemy stamps its stack, stage and logical ID into the vault's metadata
 * to recognise the vaults it owns.
 * @see https://platform.claude.com/docs/en/managed-agents/vaults
 *
 * ### Creating a Vault
 * **Example:** A vault for the team's shared credentials
 * ```typescript
 * const vault = yield* Anthropic.Vault("Team", {});
 * ```
 *
 * **Example:** A named vault with metadata
 * ```typescript
 * const vault = yield* Anthropic.Vault("Alice", {
 *   name: "Alice",
 *   metadata: { external_user_id: "usr_abc123" },
 * });
 * ```
 *
 * ### Adding credentials
 * **Example:** A bearer token for an MCP server
 * ```typescript
 * const vault = yield* Anthropic.Vault("Team", {});
 * yield* Anthropic.VaultCredential("Linear", {
 *   vault: vault.vaultId,
 *   auth: {
 *     type: "static_bearer",
 *     mcpServerUrl: "https://mcp.linear.app/mcp",
 *     token: Config.Redacted("LINEAR_API_KEY"),
 *   },
 * });
 * ```
 *
 * ### Looking up an existing vault
 * `Vault.lookup` references a vault Alchemy doesn't manage. It is read
 * during plan and deploy, never created, updated or deleted.
 *
 * **Example:** Add a credential to a vault created in the Console
 * ```typescript
 * const vault = Anthropic.Vault.lookup({ vaultId: "vlt_011CZkZDLs7fYzm1hXNPeRjv" });
 * ```
 *
 * @resource
 * @product Vault
 */
export const Vault = Resource<Vault>("Anthropic.Vault");

const toAttributes = (vault: vaults.BetaManagedAgentsVault): VaultAttributes => ({
  vaultId: vault.id,
  name: vault.display_name,
  metadata: userMetadata(vault.metadata),
  createdAt: vault.created_at,
});

/** A live vault by id; `undefined` when it is missing or archived. */
const observeVault = (vaultId: string) =>
  vaults.getVault({ vault_id: vaultId, anthropicBeta: MANAGED_AGENTS_BETA }).pipe(
    Effect.map((vault): vaults.BetaManagedAgentsVault | undefined =>
      vault.archived_at === null ? vault : undefined,
    ),
    Effect.catchTag("NotFound", () => Effect.undefined),
  );

/** The vault a run that crashed before saving state left behind, if any. */
const findOwnedVault = (id: string, instanceId: string) =>
  findOwned(id, instanceId, vaults.listVaults.items({ anthropicBeta: MANAGED_AGENTS_BETA }));

export const VaultProvider = () =>
  Provider.effect(
    Vault,
    Effect.gen(function* () {
      return {
        stables: ["vaultId", "createdAt"],
        lookup: Effect.fn(function* ({ vaultId }) {
          const vault = yield* observeVault(vaultId);
          return vault === undefined ? undefined : toAttributes(vault);
        }),
        read: Effect.fn(function* ({ id, instanceId, output }) {
          const vault =
            output !== undefined
              ? yield* observeVault(output.vaultId)
              : yield* findOwnedVault(id, instanceId);
          if (vault === undefined) return undefined;
          const attrs = toAttributes(vault);
          const ours =
            output !== undefined || (yield* hasOwnershipMetadata(id, instanceId, vault.metadata));
          return ours ? attrs : Unowned(attrs);
        }),
        reconcile: Effect.fn(function* ({ id, instanceId, news, output, session }) {
          const name = yield* physicalName(id, news.name, 255);
          const metadata = { ...news.metadata, ...(yield* ownershipMetadata(id, instanceId)) };

          // Observe — the id in state, else a vault a crashed run stamped.
          let vault =
            output !== undefined
              ? yield* observeVault(output.vaultId)
              : yield* findOwnedVault(id, instanceId);

          // Ensure
          if (vault === undefined) {
            yield* session.note(`Creating vault ${name}...`);
            vault = yield* vaults.createVault({
              anthropicBeta: MANAGED_AGENTS_BETA,
              display_name: name,
              metadata,
            });
          }

          // Sync — name and metadata, against what the API reports.
          const patch = metadataPatch(vault.metadata, metadata);
          if (vault.display_name !== name || patch !== undefined) {
            vault = yield* vaults.updateVault({
              anthropicBeta: MANAGED_AGENTS_BETA,
              vault_id: vault.id,
              display_name: name,
              metadata: patch,
            });
          }
          return toAttributes(vault);
        }),
        delete: Effect.fn(function* ({ output }) {
          yield* vaults
            .deleteVault({ vault_id: output.vaultId, anthropicBeta: MANAGED_AGENTS_BETA })
            .pipe(Effect.catchTag("NotFound", () => Effect.void));
        }),
        list: Effect.fn(function* () {
          const all = yield* Stream.runCollect(
            vaults.listVaults.items({ anthropicBeta: MANAGED_AGENTS_BETA }),
          );
          return Array.from(all)
            .filter((vault) => hasAnyAlchemyMetadata(vault.metadata))
            .map(toAttributes);
        }),
      };
    }),
  );

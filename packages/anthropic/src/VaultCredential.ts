import * as vaults from "@distilled.cloud/anthropic/unstable/beta_vaults";
import { Unowned } from "alchemy/AdoptPolicy";
import { isResolved } from "alchemy/Diff";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Effect from "effect/Effect";
import type * as Redacted from "effect/Redacted";
import { revealed, toWire } from "./internal/Case.ts";
import {
  findOwned,
  hasOwnershipMetadata,
  jsonEqual,
  MANAGED_AGENTS_BETA,
  metadataPatch,
  ownershipMetadata,
  physicalName,
  userMetadata,
} from "./internal/Ownership.ts";
import type { Providers } from "./Providers.ts";

/** A fixed bearer token for an MCP server, such as an API key or personal access token. */
export interface StaticBearerAuth {
  type: "static_bearer";
  /** URL of the MCP server the token authenticates against. Changing it replaces the credential. */
  mcpServerUrl: string;
  /** The token. Write-only: the API never returns it. */
  token: Redacted.Redacted<string>;
}

/** How the platform authenticates to the OAuth token endpoint when refreshing. */
export type TokenEndpointAuth =
  | { type: "none" }
  | { type: "client_secret_basic"; clientSecret: Redacted.Redacted<string> }
  | { type: "client_secret_post"; clientSecret: Redacted.Redacted<string> };

/** Lets the platform get a new access token when the current one expires. */
export interface McpOAuthRefresh {
  /** The OAuth refresh token. Write-only. */
  refreshToken: Redacted.Redacted<string>;
  /** Token endpoint URL. Changing it replaces the credential. */
  tokenEndpoint: string;
  /** The OAuth client id. Changing it replaces the credential. */
  clientId: string;
  /** OAuth scope for the refresh request. */
  scope?: string;
  /** OAuth resource indicator. Changing it replaces the credential. */
  resource?: string;
  /** How to authenticate to the token endpoint. */
  tokenEndpointAuth: TokenEndpointAuth;
}

/** An OAuth access token for an MCP server, optionally refreshed by the platform. */
export interface McpOAuthAuth {
  type: "mcp_oauth";
  /** URL of the MCP server the token authenticates against. Changing it replaces the credential. */
  mcpServerUrl: string;
  /** The access token. Write-only. */
  accessToken: Redacted.Redacted<string>;
  /** When `accessToken` expires, RFC 3339. Must be in the future. */
  expiresAt?: string;
  /** Refresh configuration. Adding or removing it replaces the credential. */
  refresh?: McpOAuthRefresh;
}

/**
 * A secret the agent's code sees only as a placeholder in an environment
 * variable. The platform swaps the placeholder for the value in outbound
 * requests, so the value never enters the container.
 */
export interface EnvironmentVariableAuth {
  type: "environment_variable";
  /** Name of the environment variable. Changing it replaces the credential. */
  secretName: string;
  /** The secret. Write-only. */
  secretValue: Redacted.Redacted<string>;
  /**
   * The hosts the secret is substituted on: `unrestricted` is any host the
   * environment's network policy allows; `limited` is only the hosts
   * listed (bare hostnames, IPv4 addresses, or `*.example.com`; at most 16).
   */
  networking: { type: "unrestricted" } | { type: "limited"; allowedHosts: string[] };
  /**
   * Where in the request the placeholder is substituted.
   * @default { header: true, body: true }
   */
  injectionLocation?: { header?: boolean; body?: boolean };
}

export type VaultCredentialAuth = StaticBearerAuth | McpOAuthAuth | EnvironmentVariableAuth;

export interface VaultCredentialProps {
  /** Id of the vault that holds the credential (`vlt_…`). Changing it replaces the credential. */
  vault: string;
  /**
   * Human-readable name, up to 255 characters. If omitted, a unique name is
   * generated from the stack, stage and logical ID.
   */
  name?: string;
  /**
   * What the credential authenticates and how. Its `type` cannot change
   * after creation; a different one replaces the credential.
   */
  auth: VaultCredentialAuth;
  /** Your own key-value metadata. Alchemy adds four keys of its own. */
  metadata?: Record<string, string>;
}

export interface VaultCredentialAttributes {
  /** The credential's id (`vcrd_…`). */
  credentialId: string;
  /** Id of the vault that holds the credential. */
  vaultId: string;
  /** The credential's display name. */
  name: string;
  /** The kind of credential. */
  type: VaultCredentialAuth["type"];
  /** Your metadata, without Alchemy's ownership stamp. */
  metadata: Record<string, string>;
  /** When the credential was created, RFC 3339. */
  createdAt: string;
}

export interface VaultCredential extends Resource<
  "Anthropic.VaultCredential",
  VaultCredentialProps,
  VaultCredentialAttributes,
  never,
  Providers
> {}

/**
 * A credential in a {@link Vault}: a secret a session uses to reach an MCP
 * server or an outbound API. The secret is write-only. The agent's code
 * never sees it; the platform attaches it to matching requests as they
 * leave the container.
 *
 * A vault holds one credential per MCP server URL.
 *
 * Changing a secret updates the credential in place, and sessions pick the
 * new value up on their next request. The API never returns secrets, so
 * Alchemy compares against the value it last deployed: a secret changed
 * outside Alchemy is overwritten only when the declared value changes.
 * @see https://platform.claude.com/docs/en/managed-agents/vaults
 *
 * ### MCP servers
 * **Example:** A static API key for an MCP server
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
 * **Example:** An OAuth token the platform refreshes
 * ```typescript
 * yield* Anthropic.VaultCredential("Slack", {
 *   vault: vault.vaultId,
 *   auth: {
 *     type: "mcp_oauth",
 *     mcpServerUrl: "https://mcp.slack.com/mcp",
 *     accessToken: Config.Redacted("SLACK_ACCESS_TOKEN"),
 *     expiresAt: "2027-01-01T00:00:00Z",
 *     refresh: {
 *       refreshToken: Config.Redacted("SLACK_REFRESH_TOKEN"),
 *       tokenEndpoint: "https://slack.com/api/oauth.v2.access",
 *       clientId: "1234567890.0987654321",
 *       tokenEndpointAuth: {
 *         type: "client_secret_post",
 *         clientSecret: Config.Redacted("SLACK_CLIENT_SECRET"),
 *       },
 *     },
 *   },
 * });
 * ```
 *
 * ### Outbound API secrets
 * **Example:** A GitHub token injected only into GitHub API calls
 * ```typescript
 * yield* Anthropic.VaultCredential("GitHub", {
 *   vault: vault.vaultId,
 *   auth: {
 *     type: "environment_variable",
 *     secretName: "GITHUB_TOKEN",
 *     secretValue: Config.Redacted("GITHUB_TOKEN"),
 *     networking: { type: "limited", allowedHosts: ["api.github.com"] },
 *   },
 * });
 * ```
 *
 * @resource
 * @product Vault
 */
export const VaultCredential = Resource<VaultCredential>("Anthropic.VaultCredential");

const toAttributes = (
  credential: vaults.BetaManagedAgentsCredential,
): VaultCredentialAttributes => ({
  credentialId: credential.id,
  vaultId: credential.vault_id,
  name: credential.display_name ?? "",
  type: credential.auth.type as VaultCredentialAuth["type"],
  metadata: userMetadata(credential.metadata),
  createdAt: credential.created_at,
});

/** The parts of `auth` the API fixes at creation. */
const immutableAuth = (auth: VaultCredentialAuth) => {
  switch (auth.type) {
    case "static_bearer":
      return { type: auth.type, mcpServerUrl: auth.mcpServerUrl };
    case "mcp_oauth":
      return {
        type: auth.type,
        mcpServerUrl: auth.mcpServerUrl,
        refresh:
          auth.refresh === undefined
            ? null
            : {
                tokenEndpoint: auth.refresh.tokenEndpoint,
                clientId: auth.refresh.clientId,
                resource: auth.refresh.resource ?? null,
                tokenEndpointAuth: auth.refresh.tokenEndpointAuth.type,
              },
      };
    case "environment_variable":
      return { type: auth.type, secretName: auth.secretName };
  }
};

/** The update that writes every mutable part of `auth`. */
const authUpdate = (auth: VaultCredentialAuth): vaults.BetaManagedAgentsCredentialUpdateAuth => {
  switch (auth.type) {
    case "static_bearer":
      return { type: auth.type, token: auth.token };
    case "mcp_oauth":
      return {
        type: auth.type,
        access_token: auth.accessToken,
        expires_at: auth.expiresAt,
        refresh:
          auth.refresh === undefined
            ? undefined
            : {
                refresh_token: auth.refresh.refreshToken,
                scope: auth.refresh.scope ?? "",
                token_endpoint_auth:
                  auth.refresh.tokenEndpointAuth.type === "none"
                    ? undefined
                    : {
                        type: auth.refresh.tokenEndpointAuth.type,
                        client_secret: auth.refresh.tokenEndpointAuth.clientSecret,
                      },
              },
      };
    case "environment_variable":
      return {
        type: auth.type,
        secret_value: auth.secretValue,
        networking: toWire(auth.networking) as vaults.BetaManagedAgentsCredentialNetworkingParams,
        injection_location: {
          header: auth.injectionLocation?.header ?? true,
          body: auth.injectionLocation?.body ?? true,
        },
      };
  }
};

/** A live credential by id; `undefined` when it, or its vault, is missing or archived. */
const observeCredential = (vaultId: string, credentialId: string) =>
  vaults
    .getCredential({
      vault_id: vaultId,
      credential_id: credentialId,
      anthropicBeta: MANAGED_AGENTS_BETA,
    })
    .pipe(
      Effect.map((credential): vaults.BetaManagedAgentsCredential | undefined =>
        credential.archived_at === null ? credential : undefined,
      ),
      Effect.catchTag("NotFound", () => Effect.undefined),
    );

/** The credential a run that crashed before saving state left in the vault, if any. */
const findOwnedCredential = (id: string, instanceId: string, vaultId: string) =>
  findOwned(
    id,
    instanceId,
    vaults.listCredentials.items({ vault_id: vaultId, anthropicBeta: MANAGED_AGENTS_BETA }),
  ).pipe(Effect.catchTag("NotFound", () => Effect.undefined));

export const VaultCredentialProvider = () =>
  Provider.effect(
    VaultCredential,
    Effect.gen(function* () {
      return {
        stables: ["credentialId", "vaultId", "type", "createdAt"],
        diff: Effect.fn(function* ({ olds, news, output }) {
          if (!isResolved(news)) return undefined;
          if (output !== undefined && news.vault !== output.vaultId) {
            return { action: "replace" } as const;
          }
          if (
            olds !== undefined &&
            isResolved(olds) &&
            !jsonEqual(immutableAuth(olds.auth), immutableAuth(news.auth))
          ) {
            return { action: "replace" } as const;
          }
          return undefined;
        }),
        read: Effect.fn(function* ({ id, instanceId, olds, output }) {
          const credential =
            output !== undefined
              ? yield* observeCredential(output.vaultId, output.credentialId)
              : olds !== undefined
                ? yield* findOwnedCredential(id, instanceId, olds.vault)
                : undefined;
          if (credential === undefined) return undefined;
          const attrs = toAttributes(credential);
          const ours =
            output !== undefined ||
            (yield* hasOwnershipMetadata(id, instanceId, credential.metadata));
          return ours ? attrs : Unowned(attrs);
        }),
        reconcile: Effect.fn(function* ({ id, instanceId, news, olds, output, session }) {
          const name = yield* physicalName(id, news.name, 255);
          const metadata = { ...news.metadata, ...(yield* ownershipMetadata(id, instanceId)) };

          // Observe — the id in state, else a credential a crashed run stamped.
          let credential =
            output !== undefined
              ? yield* observeCredential(output.vaultId, output.credentialId)
              : yield* findOwnedCredential(id, instanceId, news.vault);

          // Ensure
          if (credential === undefined) {
            yield* session.note(`Creating credential ${name}...`);
            const created = yield* vaults.createCredential({
              anthropicBeta: MANAGED_AGENTS_BETA,
              vault_id: news.vault,
              display_name: name,
              auth: toWire(news.auth) as vaults.BetaManagedAgentsCredentialCreateAuth,
              metadata,
            });
            return toAttributes(created);
          }

          // Sync — name and metadata against what the API reports. Secrets
          // are write-only, so `olds` is the only signal that the stored
          // ones already match; without it (adoption, a lost write), store
          // ours.
          const patch = metadataPatch(credential.metadata, metadata);
          const authChanged =
            olds === undefined || !jsonEqual(revealed(olds.auth), revealed(news.auth));
          if (credential.display_name !== name || patch !== undefined || authChanged) {
            credential = yield* vaults.updateCredential({
              anthropicBeta: MANAGED_AGENTS_BETA,
              vault_id: credential.vault_id,
              credential_id: credential.id,
              display_name: name,
              metadata: patch,
              auth: authChanged ? authUpdate(news.auth) : undefined,
            });
          }
          return toAttributes(credential);
        }),
        delete: Effect.fn(function* ({ output }) {
          yield* vaults
            .deleteCredential({
              vault_id: output.vaultId,
              credential_id: output.credentialId,
              anthropicBeta: MANAGED_AGENTS_BETA,
            })
            .pipe(Effect.catchTag("NotFound", () => Effect.void));
        }),
      };
    }),
  );

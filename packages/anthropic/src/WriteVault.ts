import * as Binding from "alchemy/Binding";
import type * as Effect from "effect/Effect";
import type { VaultCredentialsClient } from "./internal/VaultClient.ts";
import type { Vault } from "./Vault.ts";

export type {
  CreateVaultCredentialOptions,
  UpdateVaultCredentialOptions,
  VaultCredentialSecret,
  VaultCredentialInfo,
  VaultCredentialsClient,
} from "./internal/VaultClient.ts";

/**
 * Manage the credentials in a {@link Vault} from your own code: store the
 * token a user just authorized, rotate one, or remove it when they
 * disconnect a service.
 *
 * For credentials you know at deploy time, declare a
 * {@link VaultCredential} instead. For a vault per end user, created while
 * your app runs, use {@link CreateVault}.
 *
 * A credential's secret is write-only: the API never returns it.
 *
 * The host calls the API with the deploying stack's API key, bound into it
 * as a secret: Claude API keys have no scopes and cannot be created through
 * the API, so there is no narrower credential to give it.
 *
 * ### Storing a credential
 * **Example:** Save the token from an OAuth callback
 * ```typescript
 * export default class Api extends Cloudflare.Worker<Api>()(
 *   "Api",
 *   { main: import.meta.url },
 *   Effect.gen(function* () {
 *     const credentials = yield* Anthropic.WriteVault(Team);
 *     return {
 *       fetch: Effect.gen(function* () {
 *         const request = yield* HttpServerRequest;
 *         const accessToken = yield* request.text;
 *         const credential = yield* credentials.create({
 *           display_name: "Linear",
 *           auth: {
 *             type: "static_bearer",
 *             mcp_server_url: "https://mcp.linear.app/mcp",
 *             token: Redacted.make(accessToken),
 *           },
 *         });
 *         return yield* HttpServerResponse.json({ credentialId: credential.id });
 *       }).pipe(Effect.orDie),
 *     };
 *   }).pipe(Effect.provide(Anthropic.WriteVaultHttp)),
 * ) {}
 * ```
 *
 * ### Rotating a credential
 * **Example:** Replace a token in place
 * ```typescript
 * yield* credentials.update(credential.id, {
 *   auth: { type: "static_bearer", token: Redacted.make(newToken) },
 * });
 * ```
 *
 * ### Removing a credential
 * **Example:** Delete it when the user disconnects
 * ```typescript
 * yield* credentials.delete(credential.id);
 * ```
 *
 * @binding
 * @product Vault
 */
export interface WriteVault extends Binding.Service<
  WriteVault,
  "Anthropic.WriteVault",
  (vault: Vault) => Effect.Effect<VaultCredentialsClient>
> {}

export const WriteVault = Binding.Service<WriteVault>("Anthropic.WriteVault");

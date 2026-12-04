import type * as credentialbroker from "@distilled.cloud/aws/credentialbroker";
import * as Binding from "alchemy/Binding";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import type * as Effect from "effect/Effect";
import type * as Redacted from "effect/Redacted";
import type { CredentialProvider } from "./CredentialProvider.ts";
import type { RedactedSecrets } from "./internal.ts";

/** The request, with `customParameters` values `Redacted`. */
export type GetOAuthTokenRequest = RedactedSecrets<
  Omit<credentialbroker.GetOAuthTokenRequest, "credentialProviderArn">
>;

export interface GetOAuthTokenResponse extends Omit<
  credentialbroker.GetOAuthTokenResponse,
  "accessToken"
> {
  /**
   * The access token, when the broker has one. Unwrap it with
   * `Redacted.value`.
   */
  accessToken: Redacted.Redacted<string> | undefined;
}

/**
 * Runtime binding for `credentialbroker:GetOAuthToken`.
 *
 * Bind it to an OAuth `CredentialProvider` to get a callable that returns an
 * access token. The broker authenticates to the provider's authorization
 * server with the client credentials configured on the provider, so the
 * function never handles the client secret. It is granted
 * `credentialbroker:GetOAuthToken` on the provider. The broker reads the
 * client secret with the caller's own permissions, so the function is also
 * granted `secretsmanager:GetSecretValue` on the provider's secrets, for
 * requests made through the broker only (`aws:CalledVia`). Provide the
 * implementation with `Effect.provide(AWS.CredentialBroker.GetOAuthTokenHttp)`.
 *
 * The broker caches a token until it expires, for at most an hour. Pass
 * `forceAuthentication: true` to request a fresh one. `grantType` must be one
 * the provider allows.
 *
 * ### Getting Access Tokens
 * **Example:** A token for the workload itself
 * ```typescript
 * // init: bind the operation to the provider
 * const getOAuthToken = yield* AWS.CredentialBroker.GetOAuthToken(billing);
 *
 * // runtime: the token comes back Redacted
 * const { accessToken, expiresAt } = yield* getOAuthToken({
 *   grantType: "CLIENT_CREDENTIALS",
 *   scopes: ["invoices/read"],
 * });
 * ```
 *
 * **Example:** A token for an end user who has consented
 * ```typescript
 * // `sessionUri` names a consent session the user has completed
 * const { accessToken } = yield* getOAuthToken({
 *   grantType: "AUTHORIZATION_CODE",
 *   sessionUri,
 * });
 * ```
 *
 * @binding
 */
export interface GetOAuthToken extends Binding.Service<
  GetOAuthToken,
  "AWS.CredentialBroker.GetOAuthToken",
  (
    provider: CredentialProvider,
  ) => Effect.Effect<
    (
      request: GetOAuthTokenRequest,
    ) => Effect.Effect<GetOAuthTokenResponse, credentialbroker.GetOAuthTokenError, RuntimeContext>
  >
> {}

export const GetOAuthToken = Binding.Service<GetOAuthToken>("AWS.CredentialBroker.GetOAuthToken");

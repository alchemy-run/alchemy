import { makeOAuthClient } from "alchemy/Auth/OAuthFlow";

export { OAuthCredentials, OAuthError, type DeviceAuthorization } from "alchemy/Auth/OAuthFlow";

/**
 * The Daytona CLI's public WorkOS client (no secret), published by
 * `GET https://api.daytona.com/config` as `oidc.cli_client_id`. The access
 * token it issues is the `user_jwt` the Daytona control plane takes, and the
 * provider exchanges it at `POST /auth/token` for project platform tokens.
 */
export const OAUTH_CLIENT_ID = "client_01M4Z6R42TQD0JWVFESRMFHH2T";

const client = makeOAuthClient({
  clientId: OAUTH_CLIENT_ID,
  endpoints: {
    deviceAuthorization: "https://api.auth.daytona.io/user_management/authorize/device",
    token: "https://api.auth.daytona.io/user_management/authenticate",
  },
  auth: { kind: "pkce" },
  // WorkOS answers on api.auth.daytona.io but serves the device page on
  // auth.daytona.io.
  verificationHosts: ["auth.daytona.io"],
});

export const { deviceAuthorize, deviceToken, refresh, usesCurrentClient } = client;

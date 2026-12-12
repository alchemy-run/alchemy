import * as Auth0 from "@alchemy.run/auth0";

/**
 * An OIDC enterprise connection to an identity provider that doesn't exist
 * (example.com): Auth0 accepts it, and nobody can log in through it. SCIM
 * needs an enterprise connection.
 */
export const oidcConnection = (logicalId: string) =>
  Auth0.Connection(logicalId, {
    strategy: "oidc",
    options: {
      type: "front_channel",
      client_id: "alchemy-test-client",
      issuer: "https://idp.example.com",
      authorization_endpoint: "https://idp.example.com/authorize",
      token_endpoint: "https://idp.example.com/token",
      jwks_uri: "https://idp.example.com/jwks",
      scope: "openid profile email",
    } as Auth0.ConnectionOptions,
  });

// A plain async Action handler: Alchemy bundles this file and Auth0 calls
// `onExecuteCredentialsExchange` before it issues a Machine to Machine token.
import type * as Auth0 from "@alchemy.run/auth0";
import type { TierClaimEnv } from "../alchemy.run.ts";

/**
 * Adds the client's plan (its `tier` metadata) to tokens for the Reports
 * API. Auth0 runs the Action for every Machine to Machine token of the
 * tenant, so it returns at once for tokens of other APIs.
 */
export const onExecuteCredentialsExchange = async (
  event: Auth0.CredentialsExchangeEvent & { secrets: TierClaimEnv },
  api: Auth0.CredentialsExchangeApi,
) => {
  if (event.resource_server.identifier !== event.secrets.AUDIENCE) return;
  api.accessToken.setCustomClaim(
    `${event.secrets.CLAIM_NAMESPACE}/tier`,
    event.client.metadata.tier ?? "free",
  );
};

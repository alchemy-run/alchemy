import * as Auth0 from "@alchemy.run/auth0";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import { ReportsApi } from "./api.ts";

/** The claim that carries the organization a client acts for. */
export const ORG_CLAIM = "https://example.com/org_id";

/**
 * Runs before Auth0 issues a Machine to Machine token. Each client names
 * the customer organization it acts for in its metadata (`organization`);
 * the Action looks the organization up and adds its ID to the token, so
 * the API knows whose data the request is about.
 *
 * Auth0 runs every `credentials-exchange` Action for every Machine to
 * Machine token of the tenant, including the token the Action's own
 * binding requests for the Management API. The handler returns at once
 * unless the token is for the Reports API.
 */
export default class OrgClaim extends Auth0.Action<OrgClaim>()(
  "OrgClaim",
  Effect.gen(function* () {
    const api = yield* ReportsApi;
    return {
      main: import.meta.url,
      trigger: "credentials-exchange" as const,
      env: { AUDIENCE: api.identifier },
    };
  }),
  Effect.gen(function* () {
    const getOrganizationByName = yield* Auth0.GetOrganizationByName();
    return {
      onExecuteCredentialsExchange: (
        event: Auth0.CredentialsExchangeEvent,
        api: Auth0.CredentialsExchangeApi,
      ) =>
        Effect.gen(function* () {
          const audience = yield* Config.String("AUDIENCE");
          if (event.resource_server.identifier !== audience) return;
          const name = event.client.metadata.organization;
          if (!name) return;
          const organization = yield* getOrganizationByName(name);
          api.accessToken.setCustomClaim(ORG_CLAIM, organization.id);
        }),
    };
  }).pipe(Effect.provide(Auth0.GetOrganizationByNameHttp)),
) {}

import * as Auth0 from "@alchemy.run/auth0";
import * as Alchemy from "alchemy";
import * as Effect from "effect/Effect";
import { ReportsApi } from "./src/api.ts";
import OrgClaim from "./src/org-claim.ts";

export default Alchemy.Stack(
  "Auth0ActionExample",
  { providers: Auth0.providers(), state: Alchemy.localState() },
  Effect.gen(function* () {
    const api = yield* ReportsApi;

    const acme = yield* Auth0.Organization("Acme", { displayName: "Acme Corp" });

    const worker = yield* Auth0.Client("ReportsWorker", {
      appType: "non_interactive",
      grantTypes: ["client_credentials"],
      metadata: { organization: acme.name },
    });

    yield* Auth0.ClientGrant("ReportsWorkerGrant", {
      clientId: worker.clientId,
      audience: api.identifier,
      scope: ["read:reports"],
    });

    yield* OrgClaim;

    return {
      domain: worker.domain,
      clientId: worker.clientId,
      clientSecret: worker.clientSecret,
      audience: api.identifier,
      organizationId: acme.organizationId,
    };
  }),
);

import * as Auth0 from "@alchemy.run/auth0";
import * as Alchemy from "alchemy";
import * as Effect from "effect/Effect";

/** The API the Machine to Machine clients call. */
const ReportsApi = Auth0.ResourceServer("ReportsApi", {
  scopes: [{ value: "read:reports", description: "Read reports" }],
});

/**
 * An async Action: `main` is a plain handler file, and every `env` entry
 * becomes an Action secret the handler reads from `event.secrets`.
 */
export const TierClaim = Auth0.Action(
  "TierClaim",
  Effect.gen(function* () {
    const api = yield* ReportsApi;
    return {
      main: "./src/tier-claim.ts",
      trigger: "credentials-exchange",
      env: {
        AUDIENCE: api.identifier,
        CLAIM_NAMESPACE: "https://example.com",
      },
    };
  }),
);

/** `event.secrets` of the handler, typed from `env`. */
export type TierClaimEnv = Auth0.InferEnv<typeof TierClaim>;

export default Alchemy.Stack(
  "Auth0ActionAsyncExample",
  { providers: Auth0.providers(), state: Alchemy.localState() },
  Effect.gen(function* () {
    const api = yield* ReportsApi;

    // A backend service on the Pro plan, calling the Reports API.
    const worker = yield* Auth0.Client("ReportsWorker", {
      appType: "non_interactive",
      grantTypes: ["client_credentials"],
      metadata: { tier: "pro" },
    });

    yield* Auth0.ClientGrant("ReportsWorkerGrant", {
      clientId: worker.clientId,
      audience: api.identifier,
      scope: ["read:reports"],
    });

    yield* TierClaim;

    return {
      domain: worker.domain,
      clientId: worker.clientId,
      clientSecret: worker.clientSecret,
      audience: api.identifier,
    };
  }),
);

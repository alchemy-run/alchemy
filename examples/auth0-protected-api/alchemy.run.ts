import * as Auth0 from "@alchemy.run/auth0";
import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Alchemy from "alchemy";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { OrdersApi } from "./src/api.ts";
import Api from "./src/worker.ts";

export default Alchemy.Stack(
  "Auth0ProtectedApiExample",
  {
    providers: Layer.mergeAll(Cloudflare.providers(), Auth0.providers()),
    state: Alchemy.localState(),
  },
  Effect.gen(function* () {
    const api = yield* OrdersApi;

    // A backend that calls the API: a Machine to Machine application,
    // granted `read:orders` on it.
    const reporting = yield* Auth0.Client("Reporting", {
      appType: "non_interactive",
      grantTypes: ["client_credentials"],
    });
    yield* Auth0.ClientGrant("ReportingGrant", {
      clientId: reporting.clientId,
      audience: api.identifier,
      scope: ["read:orders"],
    });

    const worker = yield* Api;

    return {
      url: worker.url.as<string>(),
      audience: api.identifier,
      domain: reporting.domain,
      clientId: reporting.clientId,
      clientSecret: reporting.clientSecret,
    };
  }),
);

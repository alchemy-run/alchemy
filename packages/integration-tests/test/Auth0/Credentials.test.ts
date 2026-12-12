import * as Auth0 from "@alchemy.run/auth0";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as auth0 from "@distilled.cloud/auth0";
import * as Effect from "effect/Effect";
import { auth0Api } from "./limit.ts";

const { test } = Test.make({ limit: auth0Api, providers: Auth0.providers() });

// The profile's Machine to Machine client exchanges its secret for a
// Management API token; listing applications proves the exchange and the
// token's audience. The tenant always holds at least that M2M application.
test.provider(
  "client credentials reach the Management API",
  () =>
    Effect.gen(function* () {
      const response = yield* auth0.getClients({});
      const clients = Array.isArray(response) ? response : (response.clients ?? []);
      expect(clients.some((client) => client.app_type === "non_interactive")).toBe(true);
    }),
  { tags: ["provider:auth0", "provider:auth0:credentials", "live"], timeout: 60_000 },
);

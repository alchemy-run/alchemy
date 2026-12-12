import * as Auth0 from "@alchemy.run/auth0";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as auth0 from "@distilled.cloud/auth0";
import * as Output from "alchemy/Output";
import * as Provider from "alchemy/Provider";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schedule from "effect/Schedule";
import { auth0Api, auth0Applications } from "./limit.ts";
import { expectFound } from "./lookup.ts";

const { test } = Test.make({ limit: auth0Api, providers: Auth0.providers() });

const tags = ["provider:auth0", "provider:auth0:client-grant", "live"];

const waitUntilGone = (clientGrantId: string) =>
  auth0.getClientGrant({ id: clientGrantId }).pipe(
    Effect.as("found" as const),
    Effect.catchTag("ClientGrantNotFound", () => Effect.succeed("gone" as const)),
    Effect.repeat({
      schedule: Schedule.spaced("2 seconds"),
      until: (status) => status === "gone",
      times: 10,
    }),
  );

const scopes = [{ value: "read:items" }, { value: "write:items" }];

/**
 * A Machine to Machine application, two APIs and a grant on one of them.
 * Both APIs stay deployed in every step, so replacing the grant's audience
 * never removes the old API in the same deploy.
 */
const app = (on: "ApiA" | "ApiB", scope: string[]) =>
  Effect.gen(function* () {
    const client = yield* Auth0.Client("Machine", {
      appType: "non_interactive",
      grantTypes: ["client_credentials"],
    });
    const apiA = yield* Auth0.ResourceServer("ApiA", { scopes });
    const apiB = yield* Auth0.ResourceServer("ApiB", { scopes });
    const grant = yield* Auth0.ClientGrant("Grant", {
      clientId: client.clientId,
      audience: (on === "ApiA" ? apiA : apiB).identifier,
      scope,
    });
    return { client, apiA, apiB, grant };
  });

test.provider(
  "grant an application scopes on an API, update the scopes and move it to another API",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const first = yield* stack.deploy(app("ApiA", ["read:items"]));
      expect(first.grant.clientId).toEqual(first.client.clientId);
      expect(first.grant.audience).toEqual(first.apiA.identifier);
      expect(first.grant.scope).toEqual(["read:items"]);
      expect(first.grant.isSystem).toBe(false);

      const fetched = yield* auth0.getClientGrant({ id: first.grant.clientGrantId });
      expect(fetched.client_id).toEqual(first.client.clientId);
      expect(fetched.audience).toEqual(first.apiA.identifier);
      expect(fetched.scope).toEqual(["read:items"]);

      // Scopes update in place.
      const second = yield* stack.deploy(app("ApiA", ["read:items", "write:items"]));
      expect(second.grant.clientGrantId).toEqual(first.grant.clientGrantId);
      const refetched = yield* auth0.getClientGrant({ id: first.grant.clientGrantId });
      expect([...(refetched.scope ?? [])].sort()).toEqual(["read:items", "write:items"]);

      // A new audience replaces the grant.
      const third = yield* stack.deploy(app("ApiB", ["write:items"]));
      expect(third.grant.clientGrantId).not.toEqual(first.grant.clientGrantId);
      expect(third.grant.audience).toEqual(third.apiB.identifier);
      expect(third.grant.scope).toEqual(["write:items"]);
      expect(yield* waitUntilGone(first.grant.clientGrantId)).toEqual("gone");

      // `list` holds the grants of Alchemy's applications and APIs, never
      // the deploy's own grants.
      const provider = yield* Provider.findProvider(Auth0.ClientGrant);
      const listed = yield* provider.list();
      const ownClientId = Option.getOrUndefined(
        yield* Config.option(Config.String("AUTH0_CLIENT_ID")),
      );
      expect(listed.some((g) => g.clientGrantId === third.grant.clientGrantId)).toBe(true);
      expect(listed.some((g) => g.isSystem)).toBe(false);
      expect(listed.some((g) => g.clientId === ownClientId)).toBe(false);

      yield* expectFound(
        Auth0.ClientGrant.lookup({
          clientId: third.client.clientId,
          audience: third.apiB.identifier,
        }),
        third.grant,
      );

      yield* stack.destroy();
      expect(yield* waitUntilGone(third.grant.clientGrantId)).toEqual("gone");
    }),
  { tags, exclusive: auth0Applications, timeout: 120_000 },
);

test.provider(
  "grant an Alchemy-managed application Management API scopes",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const deployed = yield* stack.deploy(
        Effect.gen(function* () {
          const client = yield* Auth0.Client("Admin", {
            appType: "non_interactive",
            grantTypes: ["client_credentials"],
          });
          const grant = yield* Auth0.ClientGrant("ManagementGrant", {
            clientId: client.clientId,
            audience: Output.map(client.domain, (domain) => `https://${domain}/api/v2/`),
            scope: ["read:clients"],
          });
          return { client, grant };
        }),
      );
      expect(deployed.grant.audience).toEqual(`https://${deployed.client.domain}/api/v2/`);
      const fetched = yield* auth0.getClientGrant({ id: deployed.grant.clientGrantId });
      expect(fetched.scope).toEqual(["read:clients"]);

      // Listed for nuke: its application is Alchemy's.
      const provider = yield* Provider.findProvider(Auth0.ClientGrant);
      const listed = yield* provider.list();
      const ownClientId = Option.getOrUndefined(
        yield* Config.option(Config.String("AUTH0_CLIENT_ID")),
      );
      expect(listed.some((g) => g.clientGrantId === deployed.grant.clientGrantId)).toBe(true);
      expect(listed.some((g) => g.clientId === ownClientId)).toBe(false);

      yield* stack.destroy();
      expect(yield* waitUntilGone(deployed.grant.clientGrantId)).toEqual("gone");
    }),
  { tags, exclusive: auth0Applications, timeout: 120_000 },
);

import * as Auth0 from "@alchemy.run/auth0";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as auth0 from "@distilled.cloud/auth0";
import * as Provider from "alchemy/Provider";
import * as Effect from "effect/Effect";
import * as Schedule from "effect/Schedule";
import { auth0Api, auth0Applications } from "./limit.ts";

const { test } = Test.make({ limit: auth0Api, providers: Auth0.providers() });

const tags = ["provider:auth0", "provider:auth0:organizationclientgrant", "live"];

/** An out-of-band call, retried while other suites drain the tenant's rate limit. */
const distilled = <A, E extends { readonly _tag: string }, R>(effect: Effect.Effect<A, E, R>) =>
  effect.pipe(
    Effect.retry({
      while: (error) => error._tag === "TooManyRequests",
      schedule: Schedule.spaced("1500 millis"),
      times: 10,
    }),
  );

/** IDs of the grants associated with the organization, as Auth0 lists them. */
const associatedGrants = (organizationId: string) =>
  distilled(
    auth0
      .getOrganizationClientGrants({ id: organizationId })
      .pipe(
        Effect.map((page) =>
          (Array.isArray(page) ? page : (page.client_grants ?? [])).map((grant) => grant.id).sort(),
        ),
      ),
  );

/**
 * A Machine to Machine application with a grant on an API that tokens may
 * carry an organization for, two organizations, and the association with
 * one of them. Everything but the association stays deployed in every step.
 */
const app = (target: "A" | "B", organizationUsage: "allow" | "deny" = "allow") =>
  Effect.gen(function* () {
    const client = yield* Auth0.Client("Machine", {
      appType: "non_interactive",
      grantTypes: ["client_credentials"],
    });
    const api = yield* Auth0.ResourceServer("Api", { scopes: [{ value: "read:orders" }] });
    const grant = yield* Auth0.ClientGrant("Grant", {
      clientId: client.clientId,
      audience: api.identifier,
      scope: ["read:orders"],
      organizationUsage,
    });
    const a = yield* Auth0.Organization("OrgA", { displayName: "Org A" });
    const b = yield* Auth0.Organization("OrgB", { displayName: "Org B" });
    const association = yield* Auth0.OrganizationClientGrant("Association", {
      organizationId: target === "A" ? a.organizationId : b.organizationId,
      clientGrantId: grant.clientGrantId,
    });
    return { client, api, grant, a, b, association };
  });

test.provider(
  "associate a client grant with an organization, move it to another one, and delete it",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const first = yield* stack.deploy(app("A"));
      const { clientGrantId } = first.grant;
      expect(first.association.organizationId).toEqual(first.a.organizationId);
      expect(first.association.clientGrantId).toEqual(clientGrantId);
      expect(first.association.clientId).toEqual(first.client.clientId);
      expect(first.association.audience).toEqual(first.api.identifier);
      expect(first.association.scope).toEqual(["read:orders"]);
      expect(first.association.organizationUsage).toEqual("allow");
      expect(yield* associatedGrants(first.a.organizationId)).toEqual([clientGrantId]);
      expect(yield* associatedGrants(first.b.organizationId)).toEqual([]);

      // Redeploying unchanged keeps the association.
      const same = yield* stack.deploy(app("A"));
      expect(same.association).toEqual(first.association);

      // Another organization replaces the association: the old one is removed.
      const second = yield* stack.deploy(app("B"));
      expect(second.association.organizationId).toEqual(first.b.organizationId);
      expect(yield* associatedGrants(first.b.organizationId)).toEqual([clientGrantId]);
      expect(yield* associatedGrants(first.a.organizationId)).toEqual([]);

      // `list` walks the organizations Alchemy created.
      const provider = yield* Provider.findProvider(Auth0.OrganizationClientGrant);
      const listed = yield* provider.list();
      expect(
        listed.some(
          (item) =>
            item.organizationId === first.b.organizationId && item.clientGrantId === clientGrantId,
        ),
      ).toBe(true);

      yield* stack.destroy();
      const orgGone = yield* distilled(
        auth0.getOrganization({ id: first.b.organizationId }).pipe(
          Effect.as("found" as const),
          Effect.catchTag("OrganizationNotFound", () => Effect.succeed("gone" as const)),
        ),
      );
      expect(orgGone).toEqual("gone");
      const grantGone = yield* distilled(
        auth0.getClientGrant({ id: clientGrantId }).pipe(
          Effect.as("found" as const),
          Effect.catchTag("ClientGrantNotFound", () => Effect.succeed("gone" as const)),
        ),
      );
      expect(grantGone).toEqual("gone");
    }),
  { tags, exclusive: auth0Applications, timeout: 120_000 },
);

test.provider(
  "a grant whose organization usage is deny can't be associated",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const error = yield* stack.deploy(app("A", "deny")).pipe(Effect.flip);
      expect(error).toMatchObject({ _tag: "ClientGrantOrganizationUsageRequired" });
      yield* stack.destroy();
    }),
  { tags, exclusive: auth0Applications, timeout: 120_000 },
);

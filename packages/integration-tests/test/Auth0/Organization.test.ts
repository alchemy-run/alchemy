import * as Auth0 from "@alchemy.run/auth0";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as auth0 from "@distilled.cloud/auth0";
import * as Provider from "alchemy/Provider";
import * as Effect from "effect/Effect";
import * as Schedule from "effect/Schedule";
import * as Stream from "effect/Stream";
import { auth0Api } from "./limit.ts";
import { expectFound } from "./lookup.ts";

const { test } = Test.make({ limit: auth0Api, providers: Auth0.providers() });

const tags = ["provider:auth0", "provider:auth0:organization", "live"];

const waitUntilGone = (organizationId: string) =>
  auth0.getOrganization({ id: organizationId }).pipe(
    Effect.as("found" as const),
    Effect.catchTag("OrganizationNotFound", () => Effect.succeed("gone" as const)),
    Effect.repeat({
      schedule: Schedule.spaced("2 seconds"),
      until: (status) => status === "gone",
      times: 10,
    }),
  );

/** The organization's enabled connections as Auth0 holds them. */
const enabledConnectionsOf = (organizationId: string) =>
  auth0.getEnabledConnections.items({ id: organizationId, per_page: 50 }).pipe(
    Stream.runCollect,
    Effect.map((items) => Array.from(items) as auth0.OrganizationConnection[]),
  );

/**
 * A database connection and an organization its members log in with. The
 * connection stays deployed in every step.
 */
const app = (
  settings: Omit<Auth0.OrganizationProps, "enabledConnections">,
  enabled: Omit<Auth0.OrganizationEnabledConnection, "connectionId"> | undefined,
) =>
  Effect.gen(function* () {
    const connection = yield* Auth0.Connection("Members", { strategy: "auth0" });
    const organization = yield* Auth0.Organization("Acme", {
      ...settings,
      enabledConnections:
        enabled === undefined ? [] : [{ connectionId: connection.connectionId, ...enabled }],
    });
    return { connection, organization };
  });

test.provider(
  "create, update, rename and delete an organization with an enabled connection",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const first = yield* stack.deploy(
        app(
          {
            displayName: "Acme Corp",
            branding: {
              logoUrl: "https://acme.example.com/logo.png",
              colors: { primary: "#0059d6", pageBackground: "#ffffff" },
            },
            metadata: { plan: "enterprise", region: "eu" },
          },
          { assignMembershipOnLogin: false },
        ),
      );
      const { organization, connection } = first;
      expect(organization.organizationId).toMatch(/^org_/);
      expect(organization.name).toMatch(/^[a-z0-9_-]{1,50}$/);
      expect(organization.displayName).toEqual("Acme Corp");
      expect(organization.metadata).toEqual({ plan: "enterprise", region: "eu" });
      expect(organization.enabledConnections.map((c) => c.connectionId)).toEqual([
        connection.connectionId,
      ]);

      const fetched = yield* auth0.getOrganization({ id: organization.organizationId });
      expect(fetched.name).toEqual(organization.name);
      expect(fetched.display_name).toEqual("Acme Corp");
      expect(fetched.branding?.logo_url).toEqual("https://acme.example.com/logo.png");
      expect(fetched.branding?.colors).toEqual({ primary: "#0059d6", page_background: "#ffffff" });
      expect(fetched.metadata?.plan).toEqual("enterprise");
      expect(fetched.metadata?.[Auth0.organizationMetadataKeys.stack]).toBeDefined();
      expect(fetched.metadata?.[Auth0.organizationMetadataKeys.stage]).toBeDefined();
      expect(fetched.metadata?.[Auth0.organizationMetadataKeys.id]).toEqual("Acme");
      const enabled = yield* enabledConnectionsOf(organization.organizationId);
      expect(enabled.map((c) => c.connection_id)).toEqual([connection.connectionId]);
      expect(enabled[0]!.assign_membership_on_login ?? false).toBe(false);

      // Change the display name, drop the `region` key and add `tier`, and
      // change the enabled connection's settings.
      const second = yield* stack.deploy(
        app(
          { displayName: "Acme Corporation", metadata: { plan: "enterprise", tier: "gold" } },
          { assignMembershipOnLogin: true, isSignupEnabled: true },
        ),
      );
      expect(second.organization.organizationId).toEqual(organization.organizationId);
      expect(second.organization.metadata).toEqual({ plan: "enterprise", tier: "gold" });
      expect(second.organization.enabledConnections).toEqual([
        {
          connectionId: connection.connectionId,
          assignMembershipOnLogin: true,
          showAsButton: true,
          isSignupEnabled: true,
        },
      ]);

      const refetched = yield* auth0.getOrganization({ id: organization.organizationId });
      expect(refetched.display_name).toEqual("Acme Corporation");
      expect(refetched.metadata?.region).toBeUndefined();
      expect(refetched.metadata?.tier).toEqual("gold");
      expect(refetched.metadata?.[Auth0.organizationMetadataKeys.id]).toEqual("Acme");
      const updated = yield* enabledConnectionsOf(organization.organizationId);
      expect(updated.map((c) => c.connection_id)).toEqual([connection.connectionId]);
      expect(updated[0]!.assign_membership_on_login).toBe(true);
      expect(updated[0]!.is_signup_enabled).toBe(true);

      // Rename in place, with a name unique to this test and user.
      const renamedTo = `alchemy-org-${stack.stage}`
        .toLowerCase()
        .replace(/[^a-z0-9_-]/g, "-")
        .slice(0, 50);
      const third = yield* stack.deploy(
        app(
          {
            name: renamedTo,
            displayName: "Acme Corporation",
            metadata: { plan: "enterprise", tier: "gold" },
          },
          { assignMembershipOnLogin: true, isSignupEnabled: true },
        ),
      );
      expect(third.organization.organizationId).toEqual(organization.organizationId);
      expect(third.organization.name).toEqual(renamedTo);
      const renamed = yield* auth0.getNameByName({ name: renamedTo });
      expect(renamed.id).toEqual(organization.organizationId);

      // Disable the connection for the organization; the connection stays.
      const fourth = yield* stack.deploy(
        app(
          {
            name: renamedTo,
            displayName: "Acme Corporation",
            metadata: { plan: "enterprise", tier: "gold" },
          },
          undefined,
        ),
      );
      expect(fourth.organization.enabledConnections).toEqual([]);
      expect(yield* enabledConnectionsOf(organization.organizationId)).toEqual([]);

      // `list` holds only Alchemy-marked organizations.
      const provider = yield* Provider.findProvider(Auth0.Organization);
      const listed = yield* provider.list();
      expect(listed.some((o) => o.organizationId === organization.organizationId)).toBe(true);

      yield* expectFound(Auth0.Organization.lookup({ name: renamedTo }), fourth.organization);

      yield* stack.destroy();
      expect(yield* waitUntilGone(organization.organizationId)).toEqual("gone");
    }),
  { tags, timeout: 120_000 },
);

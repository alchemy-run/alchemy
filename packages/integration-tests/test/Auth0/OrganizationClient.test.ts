import * as Auth0 from "@alchemy.run/auth0";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as auth0 from "@distilled.cloud/auth0";
import * as modules from "@distilled.cloud/auth0/unstable/auth0";
import * as Provider from "alchemy/Provider";
import * as Effect from "effect/Effect";
import * as Schedule from "effect/Schedule";
import { auth0Api, auth0Applications } from "./limit.ts";

const { test } = Test.make({ limit: auth0Api, providers: Auth0.providers() });

const tags = ["provider:auth0", "provider:auth0:organizationclient", "live"];

/** An out-of-band call, retried while other suites drain the tenant's rate limit. */
const distilled = <A, E extends { readonly _tag: string }, R>(effect: Effect.Effect<A, E, R>) =>
  effect.pipe(
    Effect.retry({
      while: (error) => error._tag === "TooManyRequests",
      schedule: Schedule.spaced("1500 millis"),
      times: 10,
    }),
  );

/** The organization's associated applications as `<client id> <member access>` strings. */
const associationsOf = (organizationId: string) =>
  distilled(
    modules
      .getOrganizationClients({ id: organizationId })
      .pipe(
        Effect.map((page) =>
          page.clients
            .map((client) => `${client.client_id} ${client.use_for_member_access}`)
            .sort(),
        ),
      ),
  );

/** An application, two organizations (deployed in every step) and the association with one. */
const app = (target: "A" | "B", useForMemberAccess?: boolean) =>
  Effect.gen(function* () {
    const client = yield* Auth0.Client("Dashboard", {
      appType: "spa",
      callbacks: ["https://app.example.com/callback"],
    });
    const a = yield* Auth0.Organization("OrgA", { displayName: "Org A" });
    const b = yield* Auth0.Organization("OrgB", { displayName: "Org B" });
    const association = yield* Auth0.OrganizationClient("Association", {
      organizationId: target === "A" ? a.organizationId : b.organizationId,
      clientId: client.clientId,
      ...(useForMemberAccess !== undefined ? { useForMemberAccess } : {}),
    });
    return { client, a, b, association };
  });

test.provider(
  "associate an application with an organization, change member access, move it, and delete it",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const first = yield* stack.deploy(app("A"));
      const { clientId } = first.client;
      expect(first.association).toMatchObject({
        organizationId: first.a.organizationId,
        clientId,
        useForMemberAccess: true,
        appType: "spa",
      });
      expect(yield* associationsOf(first.a.organizationId)).toEqual([`${clientId} true`]);

      // Member access updates in place.
      const second = yield* stack.deploy(app("A", false));
      expect(second.association.useForMemberAccess).toEqual(false);
      expect(yield* associationsOf(first.a.organizationId)).toEqual([`${clientId} false`]);

      // Another organization replaces the association: the old one is removed.
      const third = yield* stack.deploy(app("B"));
      expect(third.association.organizationId).toEqual(first.b.organizationId);
      expect(third.association.useForMemberAccess).toEqual(true);
      expect(yield* associationsOf(first.b.organizationId)).toEqual([`${clientId} true`]);
      expect(yield* associationsOf(first.a.organizationId)).toEqual([]);

      // `list` walks the organizations Alchemy created.
      const provider = yield* Provider.findProvider(Auth0.OrganizationClient);
      const listed = yield* provider.list();
      expect(
        listed.some(
          (item) => item.organizationId === first.b.organizationId && item.clientId === clientId,
        ),
      ).toBe(true);

      yield* stack.destroy();
      const gone = yield* distilled(
        auth0.getOrganization({ id: first.b.organizationId }).pipe(
          Effect.as("found" as const),
          Effect.catchTag("OrganizationNotFound", () => Effect.succeed("gone" as const)),
        ),
      );
      expect(gone).toEqual("gone");
    }),
  { tags, exclusive: auth0Applications, timeout: 120_000 },
);

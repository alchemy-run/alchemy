import * as Auth0 from "@alchemy.run/auth0";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as auth0 from "@distilled.cloud/auth0";
import * as Provider from "alchemy/Provider";
import * as Effect from "effect/Effect";
import * as Schedule from "effect/Schedule";
import { auth0Api } from "./limit.ts";
import { expectFound } from "./lookup.ts";

const { test } = Test.make({ limit: auth0Api, providers: Auth0.providers() });

const tags = ["provider:auth0", "provider:auth0:resource-server", "live"];

const waitUntilGone = (resourceServerId: string) =>
  auth0.getResourceServer({ id: resourceServerId }).pipe(
    Effect.as("found" as const),
    Effect.catchTag("ResourceServerNotFound", () => Effect.succeed("gone" as const)),
    Effect.repeat({
      schedule: Schedule.spaced("2 seconds"),
      until: (status) => status === "gone",
      times: 10,
    }),
  );

const read = { value: "read:items", description: "Read items" };
const write = { value: "write:items", description: "Create and change items" };

test.provider(
  "create, update and replace an API",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const created = yield* stack.deploy(Auth0.ResourceServer("Api", { scopes: [read] }));
      expect(created.resourceServerId.length).toBeGreaterThan(0);
      expect(created.identifier).toEqual(`https://${created.name}`);
      expect(Auth0.hasPhysicalNameShape(created.name)).toBe(true);
      expect(created.scopes).toEqual([read]);
      expect(created.isSystem).toBe(false);

      const fetched = yield* auth0.getResourceServer({ id: created.resourceServerId });
      expect(fetched.name).toEqual(created.name);
      expect(fetched.identifier).toEqual(created.identifier);
      expect(fetched.scopes).toEqual([read]);
      // The id path also accepts the (URL-encoded) identifier.
      const byIdentifier = yield* auth0.getResourceServer({ id: created.identifier });
      expect(byIdentifier.id).toEqual(created.resourceServerId);

      // Update in place: add a scope, turn on RBAC, shorten tokens.
      const updated = yield* stack.deploy(
        Auth0.ResourceServer("Api", {
          scopes: [read, write],
          tokenLifetime: 3600,
          allowOfflineAccess: true,
          enforcePolicies: true,
          tokenDialect: "access_token_authz",
        }),
      );
      expect(updated.resourceServerId).toEqual(created.resourceServerId);
      expect(updated.identifier).toEqual(created.identifier);
      expect(updated.scopes).toEqual([read, write]);

      const refetched = yield* auth0.getResourceServer({ id: created.resourceServerId });
      expect(refetched.scopes).toEqual([read, write]);
      expect(refetched.token_lifetime).toEqual(3600);
      expect(refetched.allow_offline_access).toBe(true);
      expect(refetched.enforce_policies).toBe(true);
      expect(refetched.token_dialect).toEqual("access_token_authz");

      // A new identifier replaces the API.
      const identifier = `https://rs-replace-${stack.stage}.alchemy.test`;
      const replaced = yield* stack.deploy(
        Auth0.ResourceServer("Api", { identifier, scopes: [read] }),
      );
      expect(replaced.resourceServerId).not.toEqual(created.resourceServerId);
      expect(replaced.identifier).toEqual(identifier);
      expect(replaced.scopes).toEqual([read]);
      expect(yield* waitUntilGone(created.resourceServerId)).toEqual("gone");

      yield* stack.destroy();
      expect(yield* waitUntilGone(replaced.resourceServerId)).toEqual("gone");
    }),
  { tags, timeout: 120_000 },
);

test.provider(
  "an API is listed, the system API is not, and it can be looked up",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const api = yield* stack.deploy(
        Auth0.ResourceServer("Listed", { scopes: [read], tokenLifetime: 7200 }),
      );

      // `list` holds only custom APIs with a generated name: this one, and
      // never the Auth0 Management API (a system API).
      const provider = yield* Provider.findProvider(Auth0.ResourceServer);
      const listed = yield* provider.list();
      expect(listed.some((rs) => rs.resourceServerId === api.resourceServerId)).toBe(true);
      expect(listed.some((rs) => rs.isSystem)).toBe(false);
      expect(listed.some((rs) => rs.identifier.endsWith("/api/v2/"))).toBe(false);

      yield* expectFound(Auth0.ResourceServer.lookup({ identifier: api.identifier }), api);

      yield* stack.destroy();
      expect(yield* waitUntilGone(api.resourceServerId)).toEqual("gone");
    }),
  { tags, timeout: 120_000 },
);

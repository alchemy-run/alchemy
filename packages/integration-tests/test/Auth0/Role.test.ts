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

const tags = ["provider:auth0", "provider:auth0:role", "live"];

const waitUntilGone = (roleId: string) =>
  auth0.getRole({ id: roleId }).pipe(
    Effect.as("found" as const),
    Effect.catchTag("RoleNotFound", () => Effect.succeed("gone" as const)),
    Effect.repeat({
      schedule: Schedule.spaced("2 seconds"),
      until: (status) => status === "gone",
      times: 10,
    }),
  );

/** The role's permissions as Auth0 holds them, as sorted `<audience> <scope>` strings. */
const permissionsOf = (roleId: string) =>
  auth0.getRolePermission.items({ id: roleId, per_page: 100 }).pipe(
    Stream.runCollect,
    Effect.map((items) =>
      (Array.from(items) as auth0.PermissionsResponsePayload[])
        .map((p) => `${p.resource_server_identifier} ${p.permission_name}`)
        .sort(),
    ),
  );

const scopes = [{ value: "read:items" }, { value: "write:items" }, { value: "delete:items" }];

/** An API and a role granted some of its scopes. The API stays deployed in every step. */
const app = (description: string, permissionNames: string[]) =>
  Effect.gen(function* () {
    const api = yield* Auth0.ResourceServer("Api", { scopes });
    const role = yield* Auth0.Role("Role", {
      description,
      permissions: permissionNames.map((permissionName) => ({
        resourceServerIdentifier: api.identifier,
        permissionName,
      })),
    });
    return { api, role };
  });

test.provider(
  "create a role with permissions, update it, list and look it up",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const first = yield* stack.deploy(app("First", ["read:items", "write:items"]));
      const { roleId } = first.role;
      expect(roleId.startsWith("rol_")).toBe(true);
      expect(Auth0.hasPhysicalNameShape(first.role.name)).toBe(true);
      expect(first.role.description).toEqual("First");
      expect(first.role.permissions.map((p) => p.permissionName)).toEqual([
        "read:items",
        "write:items",
      ]);

      const fetched = yield* auth0.getRole({ id: roleId });
      expect(fetched.name).toEqual(first.role.name);
      expect(fetched.description).toEqual("First");
      expect(yield* permissionsOf(roleId)).toEqual([
        `${first.api.identifier} read:items`,
        `${first.api.identifier} write:items`,
      ]);

      // Update in place: new description, add one permission, remove one.
      const second = yield* stack.deploy(app("Second", ["write:items", "delete:items"]));
      expect(second.role.roleId).toEqual(roleId);
      expect(second.role.name).toEqual(first.role.name);
      expect(second.role.description).toEqual("Second");
      expect(second.role.permissions.map((p) => p.permissionName)).toEqual([
        "delete:items",
        "write:items",
      ]);

      const refetched = yield* auth0.getRole({ id: roleId });
      expect(refetched.description).toEqual("Second");
      expect(yield* permissionsOf(roleId)).toEqual([
        `${first.api.identifier} delete:items`,
        `${first.api.identifier} write:items`,
      ]);

      // `list` holds the roles with a generated name.
      const provider = yield* Provider.findProvider(Auth0.Role);
      const listed = yield* provider.list();
      expect(listed.some((role) => role.roleId === roleId)).toBe(true);
      expect(listed.every((role) => Auth0.hasPhysicalNameShape(role.name))).toBe(true);

      yield* expectFound(Auth0.Role.lookup({ name: second.role.name }), second.role);

      yield* stack.destroy();
      expect(yield* waitUntilGone(roleId)).toEqual("gone");
    }),
  { tags, timeout: 120_000 },
);

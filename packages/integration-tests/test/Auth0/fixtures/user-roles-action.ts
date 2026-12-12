import * as Auth0 from "@alchemy.run/auth0";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { dispatch } from "./scenario.ts";
import { freshUser, listed } from "./user-batch.ts";

/** The database connection the role scenarios create their users in. */
export const RolesConnection = Auth0.Connection(
  "UserRolesConnection",
  Effect.gen(function* () {
    const app = yield* Auth0.Client("UserRolesConnectionApp", { appType: "regular_web" });
    return { strategy: "auth0", enabledClients: [app.clientId] };
  }),
);

/**
 * The API whose `read:things` permission the role grants. (Not
 * `UserRolesApi`: that is the scenario API `scenarioApplications("UserRoles", …)`
 * declares.)
 */
export const ThingsApi = Auth0.ResourceServer("UserRolesThingsApi", {
  scopes: [{ value: "read:things" }],
});

/** The role the `roles` scenario assigns, granting `read:things`. */
export const ThingsRole = Auth0.Role(
  "UserRolesThingsRole",
  Effect.gen(function* () {
    const api = yield* ThingsApi;
    return {
      description: "Alchemy user role bindings test",
      permissions: [{ resourceServerIdentifier: api.identifier, permissionName: "read:things" }],
    };
  }),
);

/**
 * The user role bindings on one Action: `roles` assigns the role to a user,
 * reads it back through every role list and removes it. The API's
 * identifier reaches the handler as a secret.
 */
export default class UserRolesAction extends Auth0.Action<UserRolesAction>()(
  "UserRolesBatchAction",
  Effect.gen(function* () {
    const api = yield* ThingsApi;
    return {
      main: import.meta.url,
      trigger: "credentials-exchange" as const,
      env: { THINGS_API: api.identifier },
    };
  }),
  Effect.gen(function* () {
    const createUser = yield* Auth0.CreateUser(RolesConnection);
    const deleteUser = yield* Auth0.DeleteUser();
    const assignUserRoles = yield* Auth0.AssignUserRoles(ThingsRole);
    const removeUserRoles = yield* Auth0.RemoveUserRoles(ThingsRole);
    const listUserRoles = yield* Auth0.ListUserRoles();
    const listUserEffectiveRoles = yield* Auth0.ListUserEffectiveRoles();
    const listUserPermissionRoleSources = yield* Auth0.ListUserPermissionRoleSources();
    const users = { createUser, deleteUser };

    return {
      onExecuteCredentialsExchange: dispatch({
        // Assign the role, read it back through every role list, remove it.
        "user-roles": (event) =>
          Effect.gen(function* () {
            const api = event.secrets["THINGS_API"] ?? "";
            const id = yield* freshUser(users, "roles", event);
            yield* assignUserRoles({ id });
            const roles = listed(yield* listUserRoles({ id, per_page: 10 }), "id");
            const effective = listed(yield* listUserEffectiveRoles({ id, take: 10 }), "id");
            const permissionSources = listed(
              yield* listUserPermissionRoleSources({
                id,
                resource_server_identifier: api,
                permission_name: "read:things",
              }),
              "id",
            );
            yield* removeUserRoles({ id });
            const afterRemove = listed(yield* listUserRoles({ id }), "id");
            yield* deleteUser({ id });
            return {
              roles,
              effective,
              permissionSources,
              afterRemove,
            };
          }),
      }),
    };
  }).pipe(
    Effect.provide(
      Layer.mergeAll(
        Auth0.CreateUserHttp,
        Auth0.DeleteUserHttp,
        Auth0.AssignUserRolesHttp,
        Auth0.RemoveUserRolesHttp,
        Auth0.ListUserRolesHttp,
        Auth0.ListUserEffectiveRolesHttp,
        Auth0.ListUserPermissionRoleSourcesHttp,
      ),
    ),
  ),
) {}

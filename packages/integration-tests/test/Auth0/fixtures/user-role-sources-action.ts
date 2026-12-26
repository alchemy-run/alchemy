import * as Auth0 from "@alchemy.run/auth0";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { dispatch } from "./scenario.ts";
import { freshUser, listed } from "./user-batch.ts";

/** The database connection the scenario creates its user in. */
export const RoleSourcesConnection = Auth0.Connection(
  "UserRoleSourcesConnection",
  Effect.gen(function* () {
    const app = yield* Auth0.Client("UserRoleSourcesConnectionApp", { appType: "regular_web" });
    return { strategy: "auth0", enabledClients: [app.clientId] };
  }),
);

/**
 * The API whose `read:things` permission the role grants. (Not
 * `UserRoleSourcesApi`: that is the scenario API `scenarioApplications("UserRoleSources", …)`
 * declares.)
 */
export const ThingsApi = Auth0.ResourceServer("UserRoleSourcesThingsApi", {
  scopes: [{ value: "read:things" }],
});

/** The role the `user-role-sources` scenario assigns, granting `read:things`. */
export const ThingsRole = Auth0.Role(
  "UserRoleSourcesThingsRole",
  Effect.gen(function* () {
    const api = yield* ThingsApi;
    return {
      description: "Alchemy user role bindings test",
      permissions: [{ resourceServerIdentifier: api.identifier, permissionName: "read:things" }],
    };
  }),
);

/**
 * The user role bindings that read where a user's roles come from:
 * `user-role-sources` assigns the role to a user, reads it back through the
 * effective roles and the roles granting its permission (deleting the user
 * removes it).
 * The API's identifier reaches the handler as a secret.
 */
export default class UserRoleSourcesAction extends Auth0.Action<UserRoleSourcesAction>()(
  "UserRoleSourcesBatchAction",
  Effect.gen(function* () {
    const api = yield* ThingsApi;
    return {
      main: import.meta.url,
      trigger: "credentials-exchange" as const,
      env: { THINGS_API: api.identifier },
    };
  }),
  Effect.gen(function* () {
    const createUser = yield* Auth0.CreateUser(RoleSourcesConnection);
    const deleteUser = yield* Auth0.DeleteUser();
    const assignUserRoles = yield* Auth0.AssignUserRoles(ThingsRole);
    const listUserEffectiveRoles = yield* Auth0.ListUserEffectiveRoles();
    const listUserPermissionRoleSources = yield* Auth0.ListUserPermissionRoleSources();
    const users = { createUser, deleteUser };

    return {
      onExecuteCredentialsExchange: dispatch({
        // Assign the role, read it back through every role list, remove it.
        "user-role-sources": (event) =>
          Effect.gen(function* () {
            const api = event.secrets["THINGS_API"] ?? "";
            const id = yield* freshUser(users, "rolesources", event);
            yield* assignUserRoles({ id });
            const effective = listed(yield* listUserEffectiveRoles({ id, take: 10 }), "id");
            const permissionSources = listed(
              yield* listUserPermissionRoleSources({
                id,
                resource_server_identifier: api,
                permission_name: "read:things",
              }),
              "id",
            );
            yield* deleteUser({ id });
            return {
              effective,
              permissionSources,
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
        Auth0.ListUserEffectiveRolesHttp,
        Auth0.ListUserPermissionRoleSourcesHttp,
      ),
    ),
  ),
) {}

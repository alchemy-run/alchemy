import * as Auth0 from "@alchemy.run/auth0";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { dispatch } from "./scenario.ts";
import { freshUser, listed } from "./user-batch.ts";

/** The database connection the permissions scenario creates its user in. */
export const PermissionsConnection = Auth0.Connection(
  "UserPermissionsConnection",
  Effect.gen(function* () {
    const app = yield* Auth0.Client("UserPermissionsConnectionApp", { appType: "regular_web" });
    return { strategy: "auth0", enabledClients: [app.clientId] };
  }),
);

/**
 * The user permission bindings on one Action: `permissions` grants a user
 * the scenario API's own `run:scenario` permission directly (the API the
 * token is for, `event.resource_server`), reads it back and removes it.
 */
export default class UserPermissionsAction extends Auth0.Action<UserPermissionsAction>()(
  "UserPermissionsBatchAction",
  {
    main: import.meta.url,
    trigger: "credentials-exchange",
  },
  Effect.gen(function* () {
    const createUser = yield* Auth0.CreateUser(PermissionsConnection);
    const deleteUser = yield* Auth0.DeleteUser();
    const assignUserPermissions = yield* Auth0.AssignUserPermissions();
    const removeUserPermissions = yield* Auth0.RemoveUserPermissions();
    const listUserPermissions = yield* Auth0.ListUserPermissions();
    const listUserEffectivePermissions = yield* Auth0.ListUserEffectivePermissions();
    const users = { createUser, deleteUser };

    return {
      onExecuteCredentialsExchange: dispatch({
        "user-permissions": (event) =>
          Effect.gen(function* () {
            const api = event.resource_server.identifier;
            const id = yield* freshUser(users, "permissions", event);
            const permission = { resource_server_identifier: api, permission_name: "run:scenario" };
            yield* assignUserPermissions({ id, permissions: [permission] });
            const permissions = listed(yield* listUserPermissions({ id }), "permission_name");
            const effective = listed(
              yield* listUserEffectivePermissions({ id, resource_server_identifier: api }),
              "permission_name",
            );
            yield* removeUserPermissions({ id, permissions: [permission] });
            const afterRemove = listed(yield* listUserPermissions({ id }), "permission_name");
            yield* deleteUser({ id });
            return { permissions, effective, afterRemove };
          }),
      }),
    };
  }).pipe(
    Effect.provide(
      Layer.mergeAll(
        Auth0.CreateUserHttp,
        Auth0.DeleteUserHttp,
        Auth0.AssignUserPermissionsHttp,
        Auth0.RemoveUserPermissionsHttp,
        Auth0.ListUserPermissionsHttp,
        Auth0.ListUserEffectivePermissionsHttp,
      ),
    ),
  ),
) {}

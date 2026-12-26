import * as Auth0 from "@alchemy.run/auth0";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { dispatch } from "./scenario.ts";
import { freshUser, isList, listed } from "./user-batch.ts";

/** The database connection the identities scenario creates its users in. */
export const IdentitiesConnection = Auth0.Connection(
  "UserIdentitiesConnection",
  Effect.gen(function* () {
    const app = yield* Auth0.Client("UserIdentitiesConnectionApp", { appType: "regular_web" });
    return { strategy: "auth0", enabledClients: [app.clientId] };
  }),
);

/**
 * The identity-linking bindings and the user's organization and group lists
 * on one Action (`ListUserLogs` is on the users Action and
 * `ListUserRoleSourceGroups` on the role sources one, to stay under
 * Auth0's 100 KB). The connection's ID reaches the handler as a secret.
 */
export default class UserIdentitiesAction extends Auth0.Action<UserIdentitiesAction>()(
  "UserIdentitiesBatchAction",
  Effect.gen(function* () {
    const connection = yield* IdentitiesConnection;
    return {
      main: import.meta.url,
      trigger: "credentials-exchange" as const,
      env: { CONNECTION_ID: connection.connectionId },
    };
  }),
  Effect.gen(function* () {
    const createUser = yield* Auth0.CreateUser(IdentitiesConnection);
    const deleteUser = yield* Auth0.DeleteUser();
    const linkUserIdentity = yield* Auth0.LinkUserIdentity();
    const unlinkUserIdentity = yield* Auth0.UnlinkUserIdentity();
    const listUserOrganizations = yield* Auth0.ListUserOrganizations();
    const listUserGroups = yield* Auth0.ListUserGroups();
    const users = { createUser, deleteUser };

    return {
      onExecuteCredentialsExchange: dispatch({
        // Link a second user's identity to the first, unlink it, and list
        // the first user's organizations and groups.
        "user-identities": (event) =>
          Effect.gen(function* () {
            const connectionId = event.secrets["CONNECTION_ID"] ?? "";
            const primary = yield* freshUser(users, "primary", event);
            const secondary = yield* freshUser(users, "secondary", event);
            const secondaryRaw = secondary.replace(/^auth0\|/, "");
            const linked = yield* linkUserIdentity({
              id: primary,
              provider: "auth0",
              connection_id: connectionId,
              user_id: secondaryRaw,
            });
            const unlinked = yield* unlinkUserIdentity({
              id: primary,
              provider: "auth0",
              user_id: secondaryRaw,
            });
            const organizations = yield* listUserOrganizations({ id: primary, per_page: 5 });
            const groups = yield* listUserGroups({ id: primary, per_page: 5 });
            yield* deleteUser({ id: primary });
            yield* deleteUser({ id: secondary });
            return {
              linked: listed(linked, "user_id"),
              unlinked: listed(unlinked, "user_id"),
              secondaryRaw,
              organizations: isList(organizations),
              groups: isList(groups),
            };
          }),
      }),
    };
  }).pipe(
    Effect.provide(
      Layer.mergeAll(
        Auth0.CreateUserHttp,
        Auth0.DeleteUserHttp,
        Auth0.LinkUserIdentityHttp,
        Auth0.UnlinkUserIdentityHttp,
        Auth0.ListUserOrganizationsHttp,
        Auth0.ListUserGroupsHttp,
      ),
    ),
  ),
) {}

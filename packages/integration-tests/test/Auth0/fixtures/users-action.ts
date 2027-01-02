import * as Auth0 from "@alchemy.run/auth0";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import { dispatch } from "./scenario.ts";
import { isList } from "./user-batch.ts";

/**
 * The database connection the users scenario creates its user in. Auth0
 * refuses users in a connection no application has enabled ("The
 * connection is disabled"), so it enables one of its own.
 */
export const UsersConnection = Auth0.Connection(
  "UsersBatchConnection",
  Effect.gen(function* () {
    const app = yield* Auth0.Client("UsersBatchConnectionApp", { appType: "regular_web" });
    return { strategy: "auth0", enabledClients: [app.clientId] };
  }),
);

/**
 * The user bindings on one Action: `users` runs a user's whole life through
 * them (create, read, update, find by email, list, list its logs, delete). The user is
 * named after the scenario's application, so a retried token finds and
 * replaces the one an earlier attempt left.
 */
export default class UsersAction extends Auth0.Action<UsersAction>()(
  "UsersBatchAction",
  {
    main: import.meta.url,
    trigger: "credentials-exchange",
  },
  Effect.gen(function* () {
    const createUser = yield* Auth0.CreateUser(UsersConnection);
    const getUser = yield* Auth0.GetUser();
    const updateUser = yield* Auth0.UpdateUser();
    const getUsersByEmail = yield* Auth0.GetUsersByEmail();
    const listUsers = yield* Auth0.ListUsers();
    const deleteUser = yield* Auth0.DeleteUser();
    const listUserLogs = yield* Auth0.ListUserLogs();

    return {
      onExecuteCredentialsExchange: dispatch({
        users: (event) =>
          Effect.gen(function* () {
            const email = `bindings-${event.client.client_id.toLowerCase()}@example.com`;
            for (const stale of yield* getUsersByEmail({ email })) {
              if (stale.user_id) yield* deleteUser({ id: stale.user_id });
            }
            const created = yield* createUser({
              email,
              password: Redacted.make(`Alchemy-${event.client.client_id.slice(0, 8)}-9aZ!`),
              email_verified: true,
            });
            const id = created.user_id ?? "";
            const read = yield* getUser({ id, fields: "user_id,email", include_fields: true });
            yield* updateUser({ id, app_metadata: { bindings: "updated" } });
            const updated = yield* getUser({ id, fields: "app_metadata", include_fields: true });
            const byEmail = yield* getUsersByEmail({ email, fields: "user_id" });
            const listed = yield* listUsers({
              per_page: 5,
              fields: "user_id",
              include_fields: true,
            });
            const logs = yield* listUserLogs({ id, per_page: 5 });
            yield* deleteUser({ id });
            const gone = yield* getUser({ id, fields: "user_id", include_fields: true }).pipe(
              Effect.as(false),
              Effect.catchTag("NotFound", () => Effect.succeed(true)),
            );
            return {
              created: id.startsWith("auth0|"),
              readEmail: read.email === email,
              updated: updated.app_metadata?.["bindings"],
              byEmail: byEmail.map((user) => user.user_id).includes(id),
              listed: Array.isArray(listed),
              logs: isList(logs),
              gone,
            };
          }),
      }),
    };
  }).pipe(
    Effect.provide(
      Layer.mergeAll(
        Auth0.CreateUserHttp,
        Auth0.GetUserHttp,
        Auth0.UpdateUserHttp,
        Auth0.GetUsersByEmailHttp,
        Auth0.ListUsersHttp,
        Auth0.DeleteUserHttp,
        Auth0.ListUserLogsHttp,
      ),
    ),
  ),
) {}

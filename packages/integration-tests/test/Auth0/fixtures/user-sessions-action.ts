import * as Auth0 from "@alchemy.run/auth0";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Result from "effect/Result";
import { dispatch } from "./scenario.ts";
import { failure, freshUser, isList, outcome } from "./user-batch.ts";

/** The database connection the scenario creates its user in. */
export const SessionsConnection = Auth0.Connection(
  "UserSessionsConnection",
  Effect.gen(function* () {
    const app = yield* Auth0.Client("UserSessionsConnectionApp", { appType: "regular_web" });
    return { strategy: "auth0", enabledClients: [app.clientId] };
  }),
);

/** A session ID no session has: sessions exist only after an interactive login. */
export const MISSING_SESSION = "alchemy-missing-session";

/**
 * The session bindings on one Action: `sessions` lists and deletes a new
 * user's sessions (it has none), and probes the per-session operations
 * with a session that doesn't exist.
 */
export default class UserSessionsAction extends Auth0.Action<UserSessionsAction>()(
  "UserSessionsBatchAction",
  {
    main: import.meta.url,
    trigger: "credentials-exchange",
  },
  Effect.gen(function* () {
    const createUser = yield* Auth0.CreateUser(SessionsConnection);
    const deleteUser = yield* Auth0.DeleteUser();
    const listUserSessions = yield* Auth0.ListUserSessions();
    const deleteUserSessions = yield* Auth0.DeleteUserSessions();
    const getSession = yield* Auth0.GetSession();
    const updateSession = yield* Auth0.UpdateSession();
    const deleteSession = yield* Auth0.DeleteSession();
    const users = { createUser, deleteUser };

    return {
      onExecuteCredentialsExchange: dispatch({
        "user-sessions": (event) =>
          Effect.gen(function* () {
            const id = yield* freshUser(users, "sessions", event);
            const listed = yield* Effect.result(listUserSessions({ user_id: id }));
            const deleted = yield* outcome(deleteUserSessions({ user_id: id }));
            const read = yield* outcome(getSession({ id: MISSING_SESSION }));
            const updated = yield* outcome(
              updateSession({ id: MISSING_SESSION, session_metadata: { alchemy: "test" } }),
            );
            const deletedOne = yield* outcome(deleteSession({ id: MISSING_SESSION }));
            yield* deleteUser({ id });
            return {
              ListUserSessions: Result.isSuccess(listed)
                ? isList(listed.success)
                  ? "ok"
                  : "not a list"
                : failure(listed.failure),
              DeleteUserSessions: deleted,
              GetSession: read,
              UpdateSession: updated,
              DeleteSession: deletedOne,
            };
          }),
      }),
    };
  }).pipe(
    Effect.provide(
      Layer.mergeAll(
        Auth0.CreateUserHttp,
        Auth0.DeleteUserHttp,
        Auth0.ListUserSessionsHttp,
        Auth0.DeleteUserSessionsHttp,
        Auth0.GetSessionHttp,
        Auth0.UpdateSessionHttp,
        Auth0.DeleteSessionHttp,
      ),
    ),
  ),
) {}

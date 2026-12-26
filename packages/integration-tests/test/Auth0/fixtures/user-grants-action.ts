import * as Auth0 from "@alchemy.run/auth0";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Result from "effect/Result";
import { dispatch } from "./scenario.ts";
import { failure, freshUser, isList, outcome } from "./user-batch.ts";

/** The database connection the scenario creates its user in. */
export const GrantsConnection = Auth0.Connection(
  "UserGrantsConnection",
  Effect.gen(function* () {
    const app = yield* Auth0.Client("UserGrantsConnectionApp", { appType: "regular_web" });
    return { strategy: "auth0", enabledClients: [app.clientId] };
  }),
);

/**
 * The grant bindings on one Action: `user-grants` lists and deletes a new
 * user's grants (it has none: they exist only after an interactive login),
 * and probes `DeleteGrant` with grant IDs that don't exist.
 */
export default class UserGrantsAction extends Auth0.Action<UserGrantsAction>()(
  "UserGrantsBatchAction",
  {
    main: import.meta.url,
    trigger: "credentials-exchange",
  },
  Effect.gen(function* () {
    const createUser = yield* Auth0.CreateUser(GrantsConnection);
    const deleteUser = yield* Auth0.DeleteUser();
    const listGrants = yield* Auth0.ListGrants();
    const deleteGrant = yield* Auth0.DeleteGrant();
    const deleteUserGrants = yield* Auth0.DeleteUserGrants();

    return {
      onExecuteCredentialsExchange: dispatch({
        "user-grants": (event) =>
          Effect.gen(function* () {
            const userId = yield* freshUser({ createUser, deleteUser }, "grants", event);
            const grants = yield* Effect.result(listGrants({ user_id: userId, per_page: 5 }));
            const deleted = yield* outcome(deleteGrant({ id: "000000000000000000000000" }));
            const malformed = yield* outcome(deleteGrant({ id: "alchemy-missing-grant" }));
            const deletedForUser = yield* outcome(deleteUserGrants({ user_id: userId }));
            yield* deleteUser({ id: userId });
            return {
              ListGrants: Result.isSuccess(grants)
                ? isList(grants.success)
                  ? "ok"
                  : "not a list"
                : failure(grants.failure),
              DeleteGrant: deleted,
              DeleteGrantMalformed: malformed,
              DeleteUserGrants: deletedForUser,
            };
          }),
      }),
    };
  }).pipe(
    Effect.provide(
      Layer.mergeAll(
        Auth0.CreateUserHttp,
        Auth0.DeleteUserHttp,
        Auth0.ListGrantsHttp,
        Auth0.DeleteGrantHttp,
        Auth0.DeleteUserGrantsHttp,
      ),
    ),
  ),
) {}

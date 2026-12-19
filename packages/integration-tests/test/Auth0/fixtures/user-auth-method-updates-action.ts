import * as Auth0 from "@alchemy.run/auth0";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Result from "effect/Result";
import { dispatch } from "./scenario.ts";
import { failure, freshUser, listed, outcome, userEmail } from "./user-batch.ts";

/** The database connection the scenario creates its user in. */
export const AuthMethodUpdatesConnection = Auth0.Connection(
  "UserAuthMethodUpdatesConnection",
  Effect.gen(function* () {
    const app = yield* Auth0.Client("UserAuthMethodUpdatesConnectionApp", {
      appType: "regular_web",
    });
    return { strategy: "auth0", enabledClients: [app.clientId] };
  }),
);

/**
 * The authentication-method bindings that list and rename a method, on
 * their own Action (see `user-auth-methods-action.ts`): `user-auth-method-updates`
 * gives a user an email authentication method, lists and renames it
 * (deleting the user deletes it).
 */
export default class UserAuthMethodUpdatesAction extends Auth0.Action<UserAuthMethodUpdatesAction>()(
  "UserAuthMethodUpdatesBatchAction",
  {
    main: import.meta.url,
    trigger: "credentials-exchange",
  },
  Effect.gen(function* () {
    const createUser = yield* Auth0.CreateUser(AuthMethodUpdatesConnection);
    const deleteUser = yield* Auth0.DeleteUser();
    const createMethod = yield* Auth0.CreateUserAuthenticationMethod();
    const listMethods = yield* Auth0.ListUserAuthenticationMethods();
    const updateMethod = yield* Auth0.UpdateUserAuthenticationMethod();
    const users = { createUser, deleteUser };

    return {
      onExecuteCredentialsExchange: dispatch({
        "user-auth-method-updates": (event) =>
          Effect.gen(function* () {
            const id = yield* freshUser(users, "methodupdates", event);
            const created = yield* Effect.result(
              createMethod({ id, type: "email", email: userEmail("methodupdates", event) }),
            );
            // Without a created method, the calls below probe a missing one.
            const methodId = Result.isSuccess(created)
              ? (created.success.id ?? "")
              : "email|dev_0000000000000000";
            const list = yield* Effect.result(listMethods({ id }));
            const updated = yield* outcome(
              updateMethod({ id, authentication_method_id: methodId, name: "alchemy" }),
            );
            yield* deleteUser({ id });
            return {
              CreateUserAuthenticationMethod: Result.isSuccess(created)
                ? "ok"
                : failure(created.failure),
              ListUserAuthenticationMethods: Result.isSuccess(list)
                ? listed(list.success, "id").includes(methodId)
                  ? "listed"
                  : "ok"
                : failure(list.failure),
              UpdateUserAuthenticationMethod: updated,
            };
          }),
      }),
    };
  }).pipe(
    Effect.provide(
      Layer.mergeAll(
        Auth0.CreateUserHttp,
        Auth0.DeleteUserHttp,
        Auth0.CreateUserAuthenticationMethodHttp,
        Auth0.ListUserAuthenticationMethodsHttp,
        Auth0.UpdateUserAuthenticationMethodHttp,
      ),
    ),
  ),
) {}

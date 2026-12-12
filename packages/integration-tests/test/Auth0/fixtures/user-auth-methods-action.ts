import * as Auth0 from "@alchemy.run/auth0";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Result from "effect/Result";
import { dispatch } from "./scenario.ts";
import { failure, freshUser, listed, outcome, userEmail } from "./user-batch.ts";

/** The database connection the scenario creates its user in. */
export const AuthMethodsConnection = Auth0.Connection(
  "UserAuthMethodsConnection",
  Effect.gen(function* () {
    const app = yield* Auth0.Client("UserAuthMethodsConnectionApp", { appType: "regular_web" });
    return { strategy: "auth0", enabledClients: [app.clientId] };
  }),
);

/**
 * The authentication-method bindings on one Action: `methods` gives a user
 * an email authentication method, reads, lists, renames and deletes it.
 */
export default class UserAuthMethodsAction extends Auth0.Action<UserAuthMethodsAction>()(
  "UserAuthMethodsBatchAction",
  {
    main: import.meta.url,
    trigger: "credentials-exchange",
  },
  Effect.gen(function* () {
    const createUser = yield* Auth0.CreateUser(AuthMethodsConnection);
    const deleteUser = yield* Auth0.DeleteUser();
    const createMethod = yield* Auth0.CreateUserAuthenticationMethod();
    const getMethod = yield* Auth0.GetUserAuthenticationMethod();
    const listMethods = yield* Auth0.ListUserAuthenticationMethods();
    const updateMethod = yield* Auth0.UpdateUserAuthenticationMethod();
    const deleteMethod = yield* Auth0.DeleteUserAuthenticationMethod();
    const users = { createUser, deleteUser };

    return {
      onExecuteCredentialsExchange: dispatch({
        "user-auth-methods": (event) =>
          Effect.gen(function* () {
            const id = yield* freshUser(users, "methods", event);
            const created = yield* Effect.result(
              createMethod({ id, type: "email", email: userEmail("methods", event) }),
            );
            // Without a created method, the calls below probe a missing one.
            const methodId = Result.isSuccess(created)
              ? (created.success.id ?? "")
              : "email|dev_0000000000000000";
            const read = yield* outcome(getMethod({ id, authentication_method_id: methodId }));
            const list = yield* Effect.result(listMethods({ id }));
            const updated = yield* outcome(
              updateMethod({ id, authentication_method_id: methodId, name: "alchemy" }),
            );
            const deleted = yield* outcome(
              deleteMethod({ id, authentication_method_id: methodId }),
            );
            yield* deleteUser({ id });
            return {
              CreateUserAuthenticationMethod: Result.isSuccess(created)
                ? "ok"
                : failure(created.failure),
              GetUserAuthenticationMethod: read,
              ListUserAuthenticationMethods: Result.isSuccess(list)
                ? listed(list.success, "id").includes(methodId)
                  ? "listed"
                  : "ok"
                : failure(list.failure),
              UpdateUserAuthenticationMethod: updated,
              DeleteUserAuthenticationMethod: deleted,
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
        Auth0.GetUserAuthenticationMethodHttp,
        Auth0.ListUserAuthenticationMethodsHttp,
        Auth0.UpdateUserAuthenticationMethodHttp,
        Auth0.DeleteUserAuthenticationMethodHttp,
      ),
    ),
  ),
) {}

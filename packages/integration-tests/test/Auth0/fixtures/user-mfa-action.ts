import * as Auth0 from "@alchemy.run/auth0";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { dispatch } from "./scenario.ts";
import { freshUser, outcome, userEmail } from "./user-batch.ts";

/** The database connection the scenario creates its user in. */
export const MfaConnection = Auth0.Connection(
  "UserMfaConnection",
  Effect.gen(function* () {
    const app = yield* Auth0.Client("UserMfaConnectionApp", { appType: "regular_web" });
    return { strategy: "auth0", enabledClients: [app.clientId] };
  }),
);

/**
 * The MFA bindings on one Action: `mfa` replaces a user's authentication
 * methods, lists its enrollments, then clears its authenticators,
 * remembered browsers and authentication methods.
 */
export default class UserMfaAction extends Auth0.Action<UserMfaAction>()(
  "UserMfaBatchAction",
  {
    main: import.meta.url,
    trigger: "credentials-exchange",
  },
  Effect.gen(function* () {
    const createUser = yield* Auth0.CreateUser(MfaConnection);
    const deleteUser = yield* Auth0.DeleteUser();
    const replaceMethods = yield* Auth0.ReplaceUserAuthenticationMethods();
    const listEnrollments = yield* Auth0.ListUserEnrollments();
    const deleteAuthenticators = yield* Auth0.DeleteUserAuthenticators();
    const invalidateRememberBrowser = yield* Auth0.InvalidateUserRememberBrowser();
    const deleteMethods = yield* Auth0.DeleteUserAuthenticationMethods();
    const users = { createUser, deleteUser };

    return {
      onExecuteCredentialsExchange: dispatch({
        "user-mfa": (event) =>
          Effect.gen(function* () {
            const id = yield* freshUser(users, "mfa", event);
            const replaced = yield* outcome(
              replaceMethods({ id, body: [{ type: "email", email: userEmail("mfa", event) }] }),
            );
            const enrollments = yield* outcome(listEnrollments({ id }));
            const authenticators = yield* outcome(deleteAuthenticators({ id }));
            const remembered = yield* outcome(invalidateRememberBrowser({ id }));
            const methods = yield* outcome(deleteMethods({ id }));
            yield* deleteUser({ id });
            return {
              ReplaceUserAuthenticationMethods: replaced,
              ListUserEnrollments: enrollments,
              DeleteUserAuthenticators: authenticators,
              InvalidateUserRememberBrowser: remembered,
              DeleteUserAuthenticationMethods: methods,
            };
          }),
      }),
    };
  }).pipe(
    Effect.provide(
      Layer.mergeAll(
        Auth0.CreateUserHttp,
        Auth0.DeleteUserHttp,
        Auth0.ReplaceUserAuthenticationMethodsHttp,
        Auth0.ListUserEnrollmentsHttp,
        Auth0.DeleteUserAuthenticatorsHttp,
        Auth0.InvalidateUserRememberBrowserHttp,
        Auth0.DeleteUserAuthenticationMethodsHttp,
      ),
    ),
  ),
) {}

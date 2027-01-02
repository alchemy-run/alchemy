import * as Auth0 from "@alchemy.run/auth0";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Result from "effect/Result";
import { dispatch } from "./scenario.ts";
import { failure, freshUser, isList, outcome } from "./user-batch.ts";

/** The database connection the scenario creates its user in. */
export const EarlyAccessTokensConnection = Auth0.Connection(
  "UserEarlyAccessTokensConnection",
  Effect.gen(function* () {
    const app = yield* Auth0.Client("UserEarlyAccessTokensConnectionApp", {
      appType: "regular_web",
    });
    return { strategy: "auth0", enabledClients: [app.clientId] };
  }),
);

/**
 * The Early Access refresh-token bindings on their own Action (their
 * module would take the grant bindings' Action past Auth0's 100 KB):
 * `user-early-access-tokens` lists and revokes a new user's refresh tokens
 * (it has none: they exist only after an interactive login).
 */
export default class UserEarlyAccessTokensAction extends Auth0.Action<UserEarlyAccessTokensAction>()(
  "UserEarlyAccessTokensBatchAction",
  {
    main: import.meta.url,
    trigger: "credentials-exchange",
  },
  Effect.gen(function* () {
    const createUser = yield* Auth0.CreateUser(EarlyAccessTokensConnection);
    const deleteUser = yield* Auth0.DeleteUser();
    const listRefreshTokens = yield* Auth0.ListRefreshTokens();
    const revokeRefreshTokens = yield* Auth0.RevokeRefreshTokens();

    return {
      onExecuteCredentialsExchange: dispatch({
        "user-early-access-tokens": (event) =>
          Effect.gen(function* () {
            const userId = yield* freshUser({ createUser, deleteUser }, "eatokens", event);
            const tokens = yield* Effect.result(listRefreshTokens({ user_id: userId }));
            const revokedTokens = yield* outcome(revokeRefreshTokens({ user_id: userId }));
            yield* deleteUser({ id: userId });
            return {
              ListRefreshTokens: Result.isSuccess(tokens)
                ? isList(tokens.success)
                  ? "ok"
                  : "not a list"
                : failure(tokens.failure),
              RevokeRefreshTokens: revokedTokens,
            };
          }),
      }),
    };
  }).pipe(
    Effect.provide(
      Layer.mergeAll(
        Auth0.CreateUserHttp,
        Auth0.DeleteUserHttp,
        Auth0.ListRefreshTokensHttp,
        Auth0.RevokeRefreshTokensHttp,
      ),
    ),
  ),
) {}

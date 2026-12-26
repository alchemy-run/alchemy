import * as Auth0 from "@alchemy.run/auth0";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Result from "effect/Result";
import { dispatch } from "./scenario.ts";
import { failure, freshUser, isList, outcome } from "./user-batch.ts";

/** The database connection the scenario creates its user in. */
export const RefreshTokensConnection = Auth0.Connection(
  "UserRefreshTokensConnection",
  Effect.gen(function* () {
    const app = yield* Auth0.Client("UserRefreshTokensConnectionApp", { appType: "regular_web" });
    return { strategy: "auth0", enabledClients: [app.clientId] };
  }),
);

/** A refresh token ID no token has: refresh tokens exist only after an interactive login. */
export const MISSING_REFRESH_TOKEN = "alchemy-missing-refresh-token";

/**
 * The refresh-token bindings on one Action: `tokens` lists and deletes a
 * new user's refresh tokens (it has none), and probes the per-token
 * operations with a token that doesn't exist.
 */
export default class UserRefreshTokensAction extends Auth0.Action<UserRefreshTokensAction>()(
  "UserRefreshTokensBatchAction",
  {
    main: import.meta.url,
    trigger: "credentials-exchange",
  },
  Effect.gen(function* () {
    const createUser = yield* Auth0.CreateUser(RefreshTokensConnection);
    const deleteUser = yield* Auth0.DeleteUser();
    const listUserRefreshTokens = yield* Auth0.ListUserRefreshTokens();
    const deleteUserRefreshTokens = yield* Auth0.DeleteUserRefreshTokens();
    const getRefreshToken = yield* Auth0.GetRefreshToken();
    const updateRefreshToken = yield* Auth0.UpdateRefreshToken();
    const deleteRefreshToken = yield* Auth0.DeleteRefreshToken();
    const users = { createUser, deleteUser };

    return {
      onExecuteCredentialsExchange: dispatch({
        "user-refresh-tokens": (event) =>
          Effect.gen(function* () {
            const id = yield* freshUser(users, "tokens", event);
            const listed = yield* Effect.result(listUserRefreshTokens({ user_id: id }));
            const deleted = yield* outcome(deleteUserRefreshTokens({ user_id: id }));
            const read = yield* outcome(getRefreshToken({ id: MISSING_REFRESH_TOKEN }));
            const updated = yield* outcome(
              updateRefreshToken({
                id: MISSING_REFRESH_TOKEN,
                refresh_token_metadata: { alchemy: "test" },
              }),
            );
            const deletedOne = yield* outcome(deleteRefreshToken({ id: MISSING_REFRESH_TOKEN }));
            yield* deleteUser({ id });
            return {
              ListUserRefreshTokens: Result.isSuccess(listed)
                ? isList(listed.success)
                  ? "ok"
                  : "not a list"
                : failure(listed.failure),
              DeleteUserRefreshTokens: deleted,
              GetRefreshToken: read,
              UpdateRefreshToken: updated,
              DeleteRefreshToken: deletedOne,
            };
          }),
      }),
    };
  }).pipe(
    Effect.provide(
      Layer.mergeAll(
        Auth0.CreateUserHttp,
        Auth0.DeleteUserHttp,
        Auth0.ListUserRefreshTokensHttp,
        Auth0.DeleteUserRefreshTokensHttp,
        Auth0.GetRefreshTokenHttp,
        Auth0.UpdateRefreshTokenHttp,
        Auth0.DeleteRefreshTokenHttp,
      ),
    ),
  ),
) {}

import * as Auth0 from "@alchemy.run/auth0";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { AuthnTokensApi, verdict } from "./authentication-apis.ts";
import { dispatch } from "./scenario.ts";

/** The request body parameter the test sends a user's access token in. */
export const USER_TOKEN_PARAM = "alchemy_user_token";

/** The request body parameter the test sends a client-credentials token for `AuthnTokensApi` in. */
export const API_TOKEN_PARAM = "alchemy_api_token";

/**
 * The bindings that call only the tenant's public endpoints, on an Action
 * whose host gets no application and no client grant, only
 * `AUTH0_DOMAIN`. `authentication-public` verifies the token for
 * `AuthnTokensApi` the test minted with another application, and reads
 * `/userinfo` with the user access token the test logged in for (both
 * sent in the token request's body, `event.request.body`), and with an
 * invalid token.
 */
export default class AuthenticationPublicAction extends Auth0.Action<AuthenticationPublicAction>()(
  "AuthnPublicBatchAction",
  { main: import.meta.url, trigger: "credentials-exchange" },
  Effect.gen(function* () {
    const verify = yield* Auth0.VerifyAccessToken(AuthnTokensApi);
    const getUserInfo = yield* Auth0.GetUserInfo();

    return {
      onExecuteCredentialsExchange: dispatch({
        "authentication-public": (event) =>
          Effect.gen(function* () {
            const body = event.request.body ?? {};
            const apiToken = body[API_TOKEN_PARAM];
            const userToken = body[USER_TOKEN_PARAM];
            if (typeof apiToken !== "string" || typeof userToken !== "string") {
              return { error: "the request body holds no tokens" };
            }
            const claims = yield* verify(apiToken);
            const user = yield* getUserInfo(userToken);
            return {
              verified: { sub: claims.sub, aud: claims.aud, azp: claims.azp, scope: claims.scope },
              userToken: yield* verdict(verify(userToken)),
              userInfo: { sub: user.sub, email: user.email },
              userInfoInvalidToken: yield* verdict(getUserInfo("not-an-access-token")),
            };
          }),
      }),
    };
  }).pipe(Effect.provide(Layer.mergeAll(Auth0.VerifyAccessTokenHttp, Auth0.GetUserInfoHttp))),
) {}

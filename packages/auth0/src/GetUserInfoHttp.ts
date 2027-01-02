import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Auth0Bindings from "./Auth0Bindings.ts";
import { GetUserInfo } from "./GetUserInfo.ts";
import { makeUserInfo } from "./internal/AuthenticationApi.ts";

/**
 * {@link GetUserInfo} over the Authentication API (`GET /userinfo`),
 * authorized by the user's access token. The host gets only `AUTH0_DOMAIN`.
 */
export const GetUserInfoHttp = Layer.effect(
  GetUserInfo,
  Effect.gen(function* () {
    const bind = yield* Auth0Bindings.Bind;
    return Effect.fn(function* () {
      if (!globalThis.__ALCHEMY_RUNTIME__) {
        yield* bind`Auth0.GetUserInfo`({ tenantDomain: true });
      }
      const getUserInfo = yield* makeUserInfo;
      return Effect.fn("Auth0.GetUserInfo")(function* (accessToken: string) {
        return yield* getUserInfo(accessToken);
      });
    });
  }),
);

import * as Binding from "alchemy/Binding";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import * as Data from "effect/Data";
import type * as Effect from "effect/Effect";

/**
 * Auth0 refused the access token (401): it is invalid or expired, was not
 * issued with the `openid` scope, or its audience does not include
 * `/userinfo`.
 */
export class UserInfoUnauthorized extends Data.TaggedError("Auth0.UserInfoUnauthorized")<{
  readonly message: string;
}> {}

/**
 * `/userinfo` could not be called or answered anything but 200 or 401 (429
 * when the tenant's Authentication API rate limit is reached).
 */
export class UserInfoRequestFailed extends Data.TaggedError("Auth0.UserInfoRequestFailed")<{
  /** HTTP status of the response, when there was one. */
  readonly status?: number;
  readonly message: string;
}> {}

/**
 * A user's profile as `/userinfo` returns it: the OpenID Connect standard
 * claims the token's scopes allow (`profile`, `email`), and custom claims
 * an Action added to the ID token.
 */
export interface UserInfo {
  /** The user's ID, e.g. `auth0|64f…`. */
  readonly sub: string;
  readonly name?: string;
  readonly nickname?: string;
  readonly picture?: string;
  readonly email?: string;
  readonly email_verified?: boolean;
  /** Last profile update, as an ISO 8601 date. */
  readonly updated_at?: string;
  readonly [claim: string]: unknown;
}

/**
 * Read the profile of the user an access token belongs to, from the
 * tenant's `/userinfo` endpoint (OpenID Connect UserInfo). Pass the access
 * token a user's application sent; it must have been issued with the
 * `openid` scope (add `profile` and `email` for those claims).
 *
 * The call is authorized by the user's token alone, so the host gets no
 * application and no client grant, only `AUTH0_DOMAIN`. Auth0 rate-limits
 * `/userinfo` per user (a 429 fails with {@link UserInfoRequestFailed}):
 * cache the result rather than calling it on every request, or read the
 * claims of the access token with {@link VerifyAccessToken} instead.
 *
 * ### Reading the caller's profile
 * **Example:** Greet the user whose token a Worker received
 * ```typescript
 * Effect.gen(function* () {
 *   const getUserInfo = yield* Auth0.GetUserInfo();
 *   return {
 *     fetch: Effect.gen(function* () {
 *       const request = yield* HttpServerRequest;
 *       const token = request.headers.authorization?.replace(/^Bearer /, "") ?? "";
 *       const user = yield* getUserInfo(token);
 *       return HttpServerResponse.text(`hello ${user.name ?? user.sub}`);
 *     }).pipe(
 *       Effect.catchTag("Auth0.UserInfoUnauthorized", () =>
 *         Effect.succeed(HttpServerResponse.text("unauthorized", { status: 401 })),
 *       ),
 *       Effect.orDie,
 *     ),
 *   };
 * }).pipe(Effect.provide(Auth0.GetUserInfoHttp));
 * ```
 *
 * @binding
 * @product User Management
 */
export interface GetUserInfo extends Binding.Service<
  GetUserInfo,
  "Auth0.GetUserInfo",
  () => Effect.Effect<
    (
      accessToken: string,
    ) => Effect.Effect<UserInfo, UserInfoUnauthorized | UserInfoRequestFailed, RuntimeContext>
  >
> {}

export const GetUserInfo = Binding.Service<GetUserInfo>("Auth0.GetUserInfo");

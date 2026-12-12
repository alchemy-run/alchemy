import type * as auth0 from "@distilled.cloud/auth0";
import * as Binding from "alchemy/Binding";
import type * as Effect from "effect/Effect";
import type { OperationClient } from "./internal/OperationClient.ts";

/** The runtime client of {@link ListUserRefreshTokens}. */
export type ListUserRefreshTokensClient = OperationClient<
  typeof auth0.getRefreshTokensForUser,
  never
>;

/**
 * Get refresh tokens for a user. Retrieve details for a user's refresh
 * tokens.
 *
 * It is tenant-level: bind it with no resource and pass the whole request.
 * The client also has `.pages` and `.items`, which stream every page of the
 * result as it is read.
 *
 * The host gets its own Machine to Machine application with the
 * `read:refresh_tokens` scope on the Management API (see `Auth0Bindings`).
 * Auth0 scopes are tenant-wide per object type: the token is not limited to
 * one object.
 *
 * Calls `GET /users/{user_id}/refresh-tokens`. The request and response are
 * the Management API's, as `@distilled.cloud/auth0` types them
 * (`GetRefreshTokensForUserRequest`).
 *
 * ### List user refresh tokens
 * **Example:** From a Worker
 * ```typescript
 * Effect.gen(function* () {
 *   const listUserRefreshTokens = yield* Auth0.ListUserRefreshTokens();
 *   return {
 *     fetch: Effect.gen(function* () {
 *       const result = yield* listUserRefreshTokens({ user_id: "auth0|5f7c8ec7c33c6c004bbafe82" });
 *       return yield* HttpServerResponse.json(result ?? {});
 *     }).pipe(Effect.orDie),
 *   };
 * }).pipe(Effect.provide(Auth0.ListUserRefreshTokensHttp));
 * ```
 *
 * @binding
 * @product User Management
 */
export interface ListUserRefreshTokens extends Binding.Service<
  ListUserRefreshTokens,
  "Auth0.ListUserRefreshTokens",
  () => Effect.Effect<ListUserRefreshTokensClient>
> {}

export const ListUserRefreshTokens = Binding.Service<ListUserRefreshTokens>(
  "Auth0.ListUserRefreshTokens",
);

import type * as auth0 from "@distilled.cloud/auth0/unstable/auth0";
import * as Binding from "alchemy/Binding";
import type * as Effect from "effect/Effect";
import type { OperationClient } from "./internal/OperationClient.ts";

/** The runtime client of {@link RevokeRefreshTokens}. */
export type RevokeRefreshTokensClient = OperationClient<typeof auth0.revokeRefreshTokens, never>;

/**
 * Revoke refresh tokens. Revoke refresh tokens in bulk by ID list, user,
 * user+client, or user+client+audience.
 *
 * It is tenant-level: bind it with no resource and pass the whole request.
 *
 * The host gets its own Machine to Machine application with the
 * `delete:refresh_tokens` scope on the Management API (see `Auth0Bindings`).
 * Auth0 scopes are tenant-wide per object type: the token is not limited to
 * one object.
 *
 * Calls `POST /refresh-tokens/revoke`. The request and response are the
 * Management API's, as `@distilled.cloud/auth0` types them
 * (`RevokeRefreshTokensRequest`). An Early Access operation: the tenant must
 * have the feature enabled.
 *
 * ### Revoke refresh tokens
 * **Example:** From a Worker
 * ```typescript
 * Effect.gen(function* () {
 *   const revokeRefreshTokens = yield* Auth0.RevokeRefreshTokens();
 *   return {
 *     fetch: Effect.gen(function* () {
 *       const result = yield* revokeRefreshTokens({ user_id: "auth0|5f7c8ec7c33c6c004bbafe82" });
 *       return yield* HttpServerResponse.json(result ?? {});
 *     }).pipe(Effect.orDie),
 *   };
 * }).pipe(Effect.provide(Auth0.RevokeRefreshTokensHttp));
 * ```
 *
 * @binding
 * @product User Management
 */
export interface RevokeRefreshTokens extends Binding.Service<
  RevokeRefreshTokens,
  "Auth0.RevokeRefreshTokens",
  () => Effect.Effect<RevokeRefreshTokensClient>
> {}

export const RevokeRefreshTokens = Binding.Service<RevokeRefreshTokens>(
  "Auth0.RevokeRefreshTokens",
);

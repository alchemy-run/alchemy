import type * as auth0 from "@distilled.cloud/auth0";
import * as Binding from "alchemy/Binding";
import type * as Effect from "effect/Effect";
import type { OperationClient } from "./internal/OperationClient.ts";

/** The runtime client of {@link UpdateRefreshToken}. */
export type UpdateRefreshTokenClient = OperationClient<typeof auth0.updateRefreshToken, never>;

/**
 * Update a refresh token. Update a refresh token by its ID.
 *
 * It is tenant-level: bind it with no resource and pass the whole request.
 *
 * The host gets its own Machine to Machine application with the
 * `update:refresh_tokens` scope on the Management API (see `Auth0Bindings`).
 * Auth0 scopes are tenant-wide per object type: the token is not limited to
 * one object.
 *
 * Calls `PATCH /refresh-tokens/{id}`. The request and response are the
 * Management API's, as `@distilled.cloud/auth0` types them
 * (`UpdateRefreshTokenRequest`).
 *
 * ### Update refresh token
 * **Example:** From a Worker
 * ```typescript
 * Effect.gen(function* () {
 *   const updateRefreshToken = yield* Auth0.UpdateRefreshToken();
 *   return {
 *     fetch: Effect.gen(function* () {
 *       const result = yield* updateRefreshToken({
 *         id: "Mbb0d9Ty8nEoV8JcDLyF3WNyBaGnLB9D",
 *         refresh_token_metadata: { device: "kiosk" },
 *       });
 *       return yield* HttpServerResponse.json(result ?? {});
 *     }).pipe(Effect.orDie),
 *   };
 * }).pipe(Effect.provide(Auth0.UpdateRefreshTokenHttp));
 * ```
 *
 * @binding
 * @product User Management
 */
export interface UpdateRefreshToken extends Binding.Service<
  UpdateRefreshToken,
  "Auth0.UpdateRefreshToken",
  () => Effect.Effect<UpdateRefreshTokenClient>
> {}

export const UpdateRefreshToken = Binding.Service<UpdateRefreshToken>("Auth0.UpdateRefreshToken");

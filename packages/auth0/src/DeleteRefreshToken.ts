import type * as auth0 from "@distilled.cloud/auth0";
import * as Binding from "alchemy/Binding";
import type * as Effect from "effect/Effect";
import type { OperationClient } from "./internal/OperationClient.ts";

/** The runtime client of {@link DeleteRefreshToken}. */
export type DeleteRefreshTokenClient = OperationClient<typeof auth0.deleteRefreshToken, never>;

/**
 * Delete a refresh token. Delete a refresh token by its ID.
 *
 * It is tenant-level: bind it with no resource and pass the whole request.
 *
 * The host gets its own Machine to Machine application with the
 * `delete:refresh_tokens` scope on the Management API (see `Auth0Bindings`).
 * Auth0 scopes are tenant-wide per object type: the token is not limited to
 * one object.
 *
 * Calls `DELETE /refresh-tokens/{id}`. The request and response are the
 * Management API's, as `@distilled.cloud/auth0` types them
 * (`DeleteRefreshTokenRequest`).
 *
 * ### Delete refresh token
 * **Example:** From a Worker
 * ```typescript
 * Effect.gen(function* () {
 *   const deleteRefreshToken = yield* Auth0.DeleteRefreshToken();
 *   return {
 *     fetch: Effect.gen(function* () {
 *       const result = yield* deleteRefreshToken({ id: "Mbb0d9Ty8nEoV8JcDLyF3WNyBaGnLB9D" });
 *       return yield* HttpServerResponse.json(result ?? {});
 *     }).pipe(Effect.orDie),
 *   };
 * }).pipe(Effect.provide(Auth0.DeleteRefreshTokenHttp));
 * ```
 *
 * @binding
 * @product User Management
 */
export interface DeleteRefreshToken extends Binding.Service<
  DeleteRefreshToken,
  "Auth0.DeleteRefreshToken",
  () => Effect.Effect<DeleteRefreshTokenClient>
> {}

export const DeleteRefreshToken = Binding.Service<DeleteRefreshToken>("Auth0.DeleteRefreshToken");

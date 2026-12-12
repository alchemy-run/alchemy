import type * as auth0 from "@distilled.cloud/auth0";
import * as Binding from "alchemy/Binding";
import type * as Effect from "effect/Effect";
import type { OperationClient } from "./internal/OperationClient.ts";

/** The runtime client of {@link GetRefreshToken}. */
export type GetRefreshTokenClient = OperationClient<typeof auth0.getRefreshToken, never>;

/**
 * Get a refresh token. Retrieve refresh token information.
 *
 * It is tenant-level: bind it with no resource and pass the whole request.
 *
 * The host gets its own Machine to Machine application with the
 * `read:refresh_tokens` scope on the Management API (see `Auth0Bindings`).
 * Auth0 scopes are tenant-wide per object type: the token is not limited to
 * one object.
 *
 * Calls `GET /refresh-tokens/{id}`. The request and response are the
 * Management API's, as `@distilled.cloud/auth0` types them
 * (`GetRefreshTokenRequest`).
 *
 * ### Get refresh token
 * **Example:** From a Worker
 * ```typescript
 * Effect.gen(function* () {
 *   const getRefreshToken = yield* Auth0.GetRefreshToken();
 *   return {
 *     fetch: Effect.gen(function* () {
 *       const result = yield* getRefreshToken({ id: "Mbb0d9Ty8nEoV8JcDLyF3WNyBaGnLB9D" });
 *       return yield* HttpServerResponse.json(result ?? {});
 *     }).pipe(Effect.orDie),
 *   };
 * }).pipe(Effect.provide(Auth0.GetRefreshTokenHttp));
 * ```
 *
 * @binding
 * @product User Management
 */
export interface GetRefreshToken extends Binding.Service<
  GetRefreshToken,
  "Auth0.GetRefreshToken",
  () => Effect.Effect<GetRefreshTokenClient>
> {}

export const GetRefreshToken = Binding.Service<GetRefreshToken>("Auth0.GetRefreshToken");

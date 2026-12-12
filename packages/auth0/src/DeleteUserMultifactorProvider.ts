import type * as auth0 from "@distilled.cloud/auth0";
import * as Binding from "alchemy/Binding";
import type * as Effect from "effect/Effect";
import type { OperationClient } from "./internal/OperationClient.ts";

/** The runtime client of {@link DeleteUserMultifactorProvider}. */
export type DeleteUserMultifactorProviderClient = OperationClient<
  typeof auth0.deleteMultifactorByProvider,
  never
>;

/**
 * Delete a User's Multi-factor Provider. Remove a
 * [multifactor](https://auth0.com/docs/multifactor-authentication)
 * authentication configuration from a user's account. This forces the user
 * to manually reconfigure the multi-factor provider.
 *
 * It is tenant-level: bind it with no resource and pass the whole request.
 *
 * The host gets its own Machine to Machine application with the
 * `update:users` scope on the Management API (see `Auth0Bindings`). Auth0
 * scopes are tenant-wide per object type: the token is not limited to one
 * object.
 *
 * Calls `DELETE /users/{id}/multifactor/{provider}`. The request and
 * response are the Management API's, as `@distilled.cloud/auth0` types them
 * (`DeleteMultifactorByProviderRequest`).
 *
 * ### Delete user multifactor provider
 * **Example:** From a Worker
 * ```typescript
 * Effect.gen(function* () {
 *   const deleteUserMultifactorProvider = yield* Auth0.DeleteUserMultifactorProvider();
 *   return {
 *     fetch: Effect.gen(function* () {
 *       const result = yield* deleteUserMultifactorProvider({
 *         id: "auth0|5f7c8ec7c33c6c004bbafe82",
 *         provider: "google-authenticator",
 *       });
 *       return yield* HttpServerResponse.json(result ?? {});
 *     }).pipe(Effect.orDie),
 *   };
 * }).pipe(Effect.provide(Auth0.DeleteUserMultifactorProviderHttp));
 * ```
 *
 * @binding
 * @product User Management
 */
export interface DeleteUserMultifactorProvider extends Binding.Service<
  DeleteUserMultifactorProvider,
  "Auth0.DeleteUserMultifactorProvider",
  () => Effect.Effect<DeleteUserMultifactorProviderClient>
> {}

export const DeleteUserMultifactorProvider = Binding.Service<DeleteUserMultifactorProvider>(
  "Auth0.DeleteUserMultifactorProvider",
);

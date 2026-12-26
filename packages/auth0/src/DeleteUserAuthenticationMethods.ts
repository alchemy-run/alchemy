import type * as auth0 from "@distilled.cloud/auth0";
import * as Binding from "alchemy/Binding";
import type * as Effect from "effect/Effect";
import type { OperationClient } from "./internal/OperationClient.ts";

/** The runtime client of {@link DeleteUserAuthenticationMethods}. */
export type DeleteUserAuthenticationMethodsClient = OperationClient<
  typeof auth0.deleteAuthenticationMethods,
  never
>;

/**
 * Delete all authentication methods for the given user. Remove all
 * authentication methods (i.e., enrolled MFA factors) from the specified
 * user account. This action cannot be undone.
 *
 * It is tenant-level: bind it with no resource and pass the whole request.
 *
 * The host gets its own Machine to Machine application with the
 * `delete:authentication_methods` scope on the Management API (see
 * `Auth0Bindings`). Auth0 scopes are tenant-wide per object type: the token
 * is not limited to one object.
 *
 * Calls `DELETE /users/{id}/authentication-methods`. The request and
 * response are the Management API's, as `@distilled.cloud/auth0` types them
 * (`DeleteAuthenticationMethodsRequest`).
 *
 * ### Delete user authentication methods
 * **Example:** From a Worker
 * ```typescript
 * Effect.gen(function* () {
 *   const deleteUserAuthenticationMethods = yield* Auth0.DeleteUserAuthenticationMethods();
 *   return {
 *     fetch: Effect.gen(function* () {
 *       const result = yield* deleteUserAuthenticationMethods({ id: "auth0|5f7c8ec7c33c6c004bbafe82" });
 *       return yield* HttpServerResponse.json(result ?? {});
 *     }).pipe(Effect.orDie),
 *   };
 * }).pipe(Effect.provide(Auth0.DeleteUserAuthenticationMethodsHttp));
 * ```
 *
 * @binding
 * @product User Management
 */
export interface DeleteUserAuthenticationMethods extends Binding.Service<
  DeleteUserAuthenticationMethods,
  "Auth0.DeleteUserAuthenticationMethods",
  () => Effect.Effect<DeleteUserAuthenticationMethodsClient>
> {}

export const DeleteUserAuthenticationMethods = Binding.Service<DeleteUserAuthenticationMethods>(
  "Auth0.DeleteUserAuthenticationMethods",
);

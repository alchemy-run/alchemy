import type * as auth0 from "@distilled.cloud/auth0";
import * as Binding from "alchemy/Binding";
import type * as Effect from "effect/Effect";
import type { OperationClient } from "./internal/OperationClient.ts";

/** The runtime client of {@link DeleteUserAuthenticationMethod}. */
export type DeleteUserAuthenticationMethodClient = OperationClient<
  typeof auth0.deleteAuthenticationMethodsByAuthenticationMethodId,
  never
>;

/**
 * Delete an authentication method by ID. Remove the authentication method
 * with the given ID from the specified user. For more information, review <a
 * href="https://auth0.com/docs/secure/multi-factor-authentication/manage-mfa-auth0-apis/manage-authentication-methods-with-management-api">Manage
 * Authentication Methods with Management API</a>.
 *
 * It is tenant-level: bind it with no resource and pass the whole request.
 *
 * The host gets its own Machine to Machine application with the
 * `delete:authentication_methods` scope on the Management API (see
 * `Auth0Bindings`). Auth0 scopes are tenant-wide per object type: the token
 * is not limited to one object.
 *
 * Calls `DELETE
 * /users/{id}/authentication-methods/{authentication_method_id}`. The
 * request and response are the Management API's, as `@distilled.cloud/auth0`
 * types them (`DeleteAuthenticationMethodsByAuthenticationMethodIdRequest`).
 *
 * ### Delete user authentication method
 * **Example:** From a Worker
 * ```typescript
 * Effect.gen(function* () {
 *   const deleteUserAuthenticationMethod = yield* Auth0.DeleteUserAuthenticationMethod();
 *   return {
 *     fetch: Effect.gen(function* () {
 *       const result = yield* deleteUserAuthenticationMethod({
 *         id: "auth0|5f7c8ec7c33c6c004bbafe82",
 *         authentication_method_id: "email|dev_0123456789abcdef",
 *       });
 *       return yield* HttpServerResponse.json(result ?? {});
 *     }).pipe(Effect.orDie),
 *   };
 * }).pipe(Effect.provide(Auth0.DeleteUserAuthenticationMethodHttp));
 * ```
 *
 * @binding
 * @product User Management
 */
export interface DeleteUserAuthenticationMethod extends Binding.Service<
  DeleteUserAuthenticationMethod,
  "Auth0.DeleteUserAuthenticationMethod",
  () => Effect.Effect<DeleteUserAuthenticationMethodClient>
> {}

export const DeleteUserAuthenticationMethod = Binding.Service<DeleteUserAuthenticationMethod>(
  "Auth0.DeleteUserAuthenticationMethod",
);

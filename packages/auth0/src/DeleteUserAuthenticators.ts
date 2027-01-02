import type * as auth0 from "@distilled.cloud/auth0";
import * as Binding from "alchemy/Binding";
import type * as Effect from "effect/Effect";
import type { OperationClient } from "./internal/OperationClient.ts";

/** The runtime client of {@link DeleteUserAuthenticators}. */
export type DeleteUserAuthenticatorsClient = OperationClient<
  typeof auth0.deleteAuthenticators,
  never
>;

/**
 * Delete All Authenticators. Remove all authenticators registered to a given
 * user ID, such as OTP, email, phone, and push-notification. This action
 * cannot be undone. For more information, review [Manage Authentication
 * Methods with Management
 * API](https://auth0.com/docs/secure/multi-factor-authentication/manage-mfa-auth0-apis/manage-authentication-methods-with-management-api).
 *
 * It is tenant-level: bind it with no resource and pass the whole request.
 *
 * The host gets its own Machine to Machine application with the
 * `delete:guardian_enrollments` scope on the Management API (see
 * `Auth0Bindings`). Auth0 scopes are tenant-wide per object type: the token
 * is not limited to one object.
 *
 * Calls `DELETE /users/{id}/authenticators`. The request and response are
 * the Management API's, as `@distilled.cloud/auth0` types them
 * (`DeleteAuthenticatorsRequest`).
 *
 * ### Delete user authenticators
 * **Example:** From a Worker
 * ```typescript
 * Effect.gen(function* () {
 *   const deleteUserAuthenticators = yield* Auth0.DeleteUserAuthenticators();
 *   return {
 *     fetch: Effect.gen(function* () {
 *       const result = yield* deleteUserAuthenticators({ id: "auth0|5f7c8ec7c33c6c004bbafe82" });
 *       return yield* HttpServerResponse.json(result ?? {});
 *     }).pipe(Effect.orDie),
 *   };
 * }).pipe(Effect.provide(Auth0.DeleteUserAuthenticatorsHttp));
 * ```
 *
 * @binding
 * @product User Management
 */
export interface DeleteUserAuthenticators extends Binding.Service<
  DeleteUserAuthenticators,
  "Auth0.DeleteUserAuthenticators",
  () => Effect.Effect<DeleteUserAuthenticatorsClient>
> {}

export const DeleteUserAuthenticators = Binding.Service<DeleteUserAuthenticators>(
  "Auth0.DeleteUserAuthenticators",
);

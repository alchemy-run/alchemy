import type * as auth0 from "@distilled.cloud/auth0";
import * as Binding from "alchemy/Binding";
import type * as Effect from "effect/Effect";
import type { OperationClient } from "./internal/OperationClient.ts";

/** The runtime client of {@link RemoveUserPermissions}. */
export type RemoveUserPermissionsClient = OperationClient<typeof auth0.deletePermissions, never>;

/**
 * Remove Permissions from a User. Remove permissions from a user.
 *
 * It is tenant-level: bind it with no resource and pass the whole request.
 *
 * The host gets its own Machine to Machine application with the
 * `update:users` scope on the Management API (see `Auth0Bindings`). Auth0
 * scopes are tenant-wide per object type: the token is not limited to one
 * object.
 *
 * Calls `DELETE /users/{id}/permissions`. The request and response are the
 * Management API's, as `@distilled.cloud/auth0` types them
 * (`DeletePermissionsRequest`).
 *
 * ### Remove user permissions
 * **Example:** From a Worker
 * ```typescript
 * Effect.gen(function* () {
 *   const removeUserPermissions = yield* Auth0.RemoveUserPermissions();
 *   return {
 *     fetch: Effect.gen(function* () {
 *       const result = yield* removeUserPermissions({
 *         id: "auth0|5f7c8ec7c33c6c004bbafe82",
 *         permissions: [
 *           { resource_server_identifier: "https://api.example.com", permission_name: "read:orders" },
 *         ],
 *       });
 *       return yield* HttpServerResponse.json(result ?? {});
 *     }).pipe(Effect.orDie),
 *   };
 * }).pipe(Effect.provide(Auth0.RemoveUserPermissionsHttp));
 * ```
 *
 * @binding
 * @product User Management
 */
export interface RemoveUserPermissions extends Binding.Service<
  RemoveUserPermissions,
  "Auth0.RemoveUserPermissions",
  () => Effect.Effect<RemoveUserPermissionsClient>
> {}

export const RemoveUserPermissions = Binding.Service<RemoveUserPermissions>(
  "Auth0.RemoveUserPermissions",
);

import type * as auth0 from "@distilled.cloud/auth0";
import * as Binding from "alchemy/Binding";
import type * as Effect from "effect/Effect";
import type { OperationClient } from "./internal/OperationClient.ts";

/** The runtime client of {@link AssignUserPermissions}. */
export type AssignUserPermissionsClient = OperationClient<typeof auth0.postPermissions, never>;

/**
 * Assign Permissions to a User. Assign permissions to a user.
 *
 * It is tenant-level: bind it with no resource and pass the whole request.
 *
 * The host gets its own Machine to Machine application with the
 * `update:users` scope on the Management API (see `Auth0Bindings`). Auth0
 * scopes are tenant-wide per object type: the token is not limited to one
 * object.
 *
 * Calls `POST /users/{id}/permissions`. The request and response are the
 * Management API's, as `@distilled.cloud/auth0` types them
 * (`PostPermissionsRequest`).
 *
 * ### Assign user permissions
 * **Example:** From a Worker
 * ```typescript
 * Effect.gen(function* () {
 *   const assignUserPermissions = yield* Auth0.AssignUserPermissions();
 *   return {
 *     fetch: Effect.gen(function* () {
 *       const result = yield* assignUserPermissions({
 *         id: "auth0|5f7c8ec7c33c6c004bbafe82",
 *         permissions: [
 *           { resource_server_identifier: "https://api.example.com", permission_name: "read:orders" },
 *         ],
 *       });
 *       return yield* HttpServerResponse.json(result ?? {});
 *     }).pipe(Effect.orDie),
 *   };
 * }).pipe(Effect.provide(Auth0.AssignUserPermissionsHttp));
 * ```
 *
 * @binding
 * @product User Management
 */
export interface AssignUserPermissions extends Binding.Service<
  AssignUserPermissions,
  "Auth0.AssignUserPermissions",
  () => Effect.Effect<AssignUserPermissionsClient>
> {}

export const AssignUserPermissions = Binding.Service<AssignUserPermissions>(
  "Auth0.AssignUserPermissions",
);

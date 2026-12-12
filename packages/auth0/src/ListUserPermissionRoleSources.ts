import type * as auth0 from "@distilled.cloud/auth0";
import * as Binding from "alchemy/Binding";
import type * as Effect from "effect/Effect";
import type { OperationClient } from "./internal/OperationClient.ts";

/** The runtime client of {@link ListUserPermissionRoleSources}. */
export type ListUserPermissionRoleSourcesClient = OperationClient<
  typeof auth0.getUserEffectivePermissionRoleSources,
  never
>;

/**
 * List the roles which grant the user a given permission (whether directly
 * or through groups). Lists the roles which grant the user a given
 * permission, including roles assigned directly to the user and those
 * inherited through group memberships.
 *
 * It is tenant-level: bind it with no resource and pass the whole request.
 * The client also has `.pages` and `.items`, which stream every page of the
 * result as it is read.
 *
 * The host gets its own Machine to Machine application with the
 * `read:user_permission_source_roles` scope on the Management API (see
 * `Auth0Bindings`). Auth0 scopes are tenant-wide per object type: the token
 * is not limited to one object.
 *
 * Calls `GET /users/{id}/effective-permissions/sources/effective-roles`. The
 * request and response are the Management API's, as `@distilled.cloud/auth0`
 * types them (`GetUserEffectivePermissionRoleSourcesRequest`).
 *
 * ### List user permission role sources
 * **Example:** From a Worker
 * ```typescript
 * Effect.gen(function* () {
 *   const listUserPermissionRoleSources = yield* Auth0.ListUserPermissionRoleSources();
 *   return {
 *     fetch: Effect.gen(function* () {
 *       const result = yield* listUserPermissionRoleSources({
 *         id: "auth0|5f7c8ec7c33c6c004bbafe82",
 *         resource_server_identifier: "https://api.example.com",
 *         permission_name: "read:orders",
 *       });
 *       return yield* HttpServerResponse.json(result ?? {});
 *     }).pipe(Effect.orDie),
 *   };
 * }).pipe(Effect.provide(Auth0.ListUserPermissionRoleSourcesHttp));
 * ```
 *
 * @binding
 * @product User Management
 */
export interface ListUserPermissionRoleSources extends Binding.Service<
  ListUserPermissionRoleSources,
  "Auth0.ListUserPermissionRoleSources",
  () => Effect.Effect<ListUserPermissionRoleSourcesClient>
> {}

export const ListUserPermissionRoleSources = Binding.Service<ListUserPermissionRoleSources>(
  "Auth0.ListUserPermissionRoleSources",
);

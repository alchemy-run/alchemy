import type * as auth0 from "@distilled.cloud/auth0";
import * as Binding from "alchemy/Binding";
import type * as Effect from "effect/Effect";
import type { OperationClient } from "./internal/OperationClient.ts";

/** The runtime client of {@link ListUserRoleSourceGroups}. */
export type ListUserRoleSourceGroupsClient = OperationClient<
  typeof auth0.getUserRoleSourceGroups,
  never
>;

/**
 * Get a user's role source groups. Lists the groups that grant a user a
 * specific role.
 *
 * It is tenant-level: bind it with no resource and pass the whole request.
 * The client also has `.pages` and `.items`, which stream every page of the
 * result as it is read.
 *
 * The host gets its own Machine to Machine application with the
 * `read:user_role_source_groups` scope on the Management API (see
 * `Auth0Bindings`). Auth0 scopes are tenant-wide per object type: the token
 * is not limited to one object.
 *
 * Calls `GET /users/{id}/effective-roles/sources/groups`. The request and
 * response are the Management API's, as `@distilled.cloud/auth0` types them
 * (`GetUserRoleSourceGroupsRequest`).
 *
 * ### List user role source groups
 * **Example:** From a Worker
 * ```typescript
 * Effect.gen(function* () {
 *   const listUserRoleSourceGroups = yield* Auth0.ListUserRoleSourceGroups();
 *   return {
 *     fetch: Effect.gen(function* () {
 *       const result = yield* listUserRoleSourceGroups({
 *         id: "auth0|5f7c8ec7c33c6c004bbafe82",
 *         role_id: "rol_0123456789abcdef",
 *       });
 *       return yield* HttpServerResponse.json(result ?? {});
 *     }).pipe(Effect.orDie),
 *   };
 * }).pipe(Effect.provide(Auth0.ListUserRoleSourceGroupsHttp));
 * ```
 *
 * @binding
 * @product User Management
 */
export interface ListUserRoleSourceGroups extends Binding.Service<
  ListUserRoleSourceGroups,
  "Auth0.ListUserRoleSourceGroups",
  () => Effect.Effect<ListUserRoleSourceGroupsClient>
> {}

export const ListUserRoleSourceGroups = Binding.Service<ListUserRoleSourceGroups>(
  "Auth0.ListUserRoleSourceGroups",
);

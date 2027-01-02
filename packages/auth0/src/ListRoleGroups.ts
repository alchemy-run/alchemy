import type * as auth0 from "@distilled.cloud/auth0";
import * as Binding from "alchemy/Binding";
import type * as Effect from "effect/Effect";
import type { OperationClient } from "./internal/OperationClient.ts";
import type { Role } from "./Role.ts";

/** The runtime client of {@link ListRoleGroups}. */
export type ListRoleGroupsClient = OperationClient<typeof auth0.getRoleGroups, "id">;

/**
 * Get a role's groups. Lists the groups to which the specified role is
 * assigned.
 *
 * Bind it to the role; the returned client fills `id` with the role's ID and
 * takes the rest of the request. The client also has `.pages` and `.items`,
 * which stream every page of the result as it is read.
 *
 * The host gets its own Machine to Machine application with the
 * `read:group_roles` scope on the Management API (see `Auth0Bindings`).
 * Auth0 scopes are tenant-wide per object type: the token is not limited to
 * one object.
 *
 * Calls `GET /roles/{id}/groups`. The request and response are the
 * Management API's, as `@distilled.cloud/auth0` types them
 * (`GetRoleGroupsRequest`).
 *
 * ### List role groups
 * **Example:** From a Worker
 * ```typescript
 * Effect.gen(function* () {
 *   const listRoleGroups = yield* Auth0.ListRoleGroups(MyRole);
 *   return {
 *     fetch: Effect.gen(function* () {
 *       const result = yield* listRoleGroups();
 *       return yield* HttpServerResponse.json(result ?? {});
 *     }).pipe(Effect.orDie),
 *   };
 * }).pipe(Effect.provide(Auth0.ListRoleGroupsHttp));
 * ```
 *
 * @binding
 * @product User Management
 */
export interface ListRoleGroups extends Binding.Service<
  ListRoleGroups,
  "Auth0.ListRoleGroups",
  (role: Role) => Effect.Effect<ListRoleGroupsClient>
> {}

export const ListRoleGroups = Binding.Service<ListRoleGroups>("Auth0.ListRoleGroups");

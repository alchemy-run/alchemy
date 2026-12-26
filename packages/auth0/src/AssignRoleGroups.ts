import type * as auth0 from "@distilled.cloud/auth0";
import * as Binding from "alchemy/Binding";
import type * as Effect from "effect/Effect";
import type { OperationClient } from "./internal/OperationClient.ts";
import type { Role } from "./Role.ts";

/** The runtime client of {@link AssignRoleGroups}. */
export type AssignRoleGroupsClient = OperationClient<typeof auth0.createRoleGroup, "id">;

/**
 * Assign groups to a role. Assign one or more groups to a specified role.
 *
 * Bind it to the role; the returned client fills `id` with the role's ID and
 * takes the rest of the request.
 *
 * The host gets its own Machine to Machine application with the
 * `create:group_roles` scope on the Management API (see `Auth0Bindings`).
 * Auth0 scopes are tenant-wide per object type: the token is not limited to
 * one object.
 *
 * Calls `POST /roles/{id}/groups`. The request and response are the
 * Management API's, as `@distilled.cloud/auth0` types them
 * (`CreateRoleGroupRequest`).
 *
 * ### Assign role groups
 * **Example:** From a Worker
 * ```typescript
 * Effect.gen(function* () {
 *   const assignRoleGroups = yield* Auth0.AssignRoleGroups(MyRole);
 *   return {
 *     fetch: Effect.gen(function* () {
 *       const result = yield* assignRoleGroups({ groups: ["grp_3KbcfsfcwV9XMR8yNBfDFP"] });
 *       return yield* HttpServerResponse.json(result ?? {});
 *     }).pipe(Effect.orDie),
 *   };
 * }).pipe(Effect.provide(Auth0.AssignRoleGroupsHttp));
 * ```
 *
 * @binding
 * @product User Management
 */
export interface AssignRoleGroups extends Binding.Service<
  AssignRoleGroups,
  "Auth0.AssignRoleGroups",
  (role: Role) => Effect.Effect<AssignRoleGroupsClient>
> {}

export const AssignRoleGroups = Binding.Service<AssignRoleGroups>("Auth0.AssignRoleGroups");

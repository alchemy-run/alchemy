import type * as auth0 from "@distilled.cloud/auth0";
import * as Binding from "alchemy/Binding";
import type * as Effect from "effect/Effect";
import type { OperationClient } from "./internal/OperationClient.ts";
import type { Role } from "./Role.ts";

/** The runtime client of {@link RemoveRoleGroups}. */
export type RemoveRoleGroupsClient = OperationClient<typeof auth0.deleteRoleGroups, "id">;

/**
 * Remove groups from a role. Unassign one or more groups from a specified
 * role.
 *
 * Bind it to the role; the returned client fills `id` with the role's ID and
 * takes the rest of the request.
 *
 * The host gets its own Machine to Machine application with the
 * `delete:group_roles` scope on the Management API (see `Auth0Bindings`).
 * Auth0 scopes are tenant-wide per object type: the token is not limited to
 * one object.
 *
 * Calls `DELETE /roles/{id}/groups`. The request and response are the
 * Management API's, as `@distilled.cloud/auth0` types them
 * (`DeleteRoleGroupsRequest`).
 *
 * ### Remove role groups
 * **Example:** From a Worker
 * ```typescript
 * Effect.gen(function* () {
 *   const removeRoleGroups = yield* Auth0.RemoveRoleGroups(MyRole);
 *   return {
 *     fetch: Effect.gen(function* () {
 *       const result = yield* removeRoleGroups({ groups: ["grp_3KbcfsfcwV9XMR8yNBfDFP"] });
 *       return yield* HttpServerResponse.json(result ?? {});
 *     }).pipe(Effect.orDie),
 *   };
 * }).pipe(Effect.provide(Auth0.RemoveRoleGroupsHttp));
 * ```
 *
 * @binding
 * @product User Management
 */
export interface RemoveRoleGroups extends Binding.Service<
  RemoveRoleGroups,
  "Auth0.RemoveRoleGroups",
  (role: Role) => Effect.Effect<RemoveRoleGroupsClient>
> {}

export const RemoveRoleGroups = Binding.Service<RemoveRoleGroups>("Auth0.RemoveRoleGroups");

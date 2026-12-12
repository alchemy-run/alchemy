import type * as auth0 from "@distilled.cloud/auth0";
import * as Binding from "alchemy/Binding";
import type * as Effect from "effect/Effect";
import type { OperationClient } from "./internal/OperationClient.ts";

/** The runtime client of {@link ListGroupRoles}. */
export type ListGroupRolesClient = OperationClient<typeof auth0.getGroupRoles, never>;

/**
 * Get a group's roles. Lists the
 * [roles](https://auth0.com/docs/manage-users/access-control/rbac) assigned
 * to a group.
 *
 * It is tenant-level: bind it with no resource and pass the whole request.
 * The client also has `.pages` and `.items`, which stream every page of the
 * result as it is read.
 *
 * The host gets its own Machine to Machine application with the
 * `read:group_roles` scope on the Management API (see `Auth0Bindings`).
 * Auth0 scopes are tenant-wide per object type: the token is not limited to
 * one object.
 *
 * Calls `GET /groups/{id}/roles`. The request and response are the
 * Management API's, as `@distilled.cloud/auth0` types them
 * (`GetGroupRolesRequest`).
 *
 * ### List group roles
 * **Example:** From a Worker
 * ```typescript
 * Effect.gen(function* () {
 *   const listGroupRoles = yield* Auth0.ListGroupRoles();
 *   return {
 *     fetch: Effect.gen(function* () {
 *       const result = yield* listGroupRoles({ id: "grp_3KbcfsfcwV9XMR8yNBfDFP" });
 *       return yield* HttpServerResponse.json(result ?? {});
 *     }).pipe(Effect.orDie),
 *   };
 * }).pipe(Effect.provide(Auth0.ListGroupRolesHttp));
 * ```
 *
 * @binding
 * @product User Management
 */
export interface ListGroupRoles extends Binding.Service<
  ListGroupRoles,
  "Auth0.ListGroupRoles",
  () => Effect.Effect<ListGroupRolesClient>
> {}

export const ListGroupRoles = Binding.Service<ListGroupRoles>("Auth0.ListGroupRoles");

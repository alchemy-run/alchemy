import type * as auth0 from "@distilled.cloud/auth0";
import * as Binding from "alchemy/Binding";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import type * as Effect from "effect/Effect";
import type { Role } from "./Role.ts";

/**
 * Read one {@link Role} at runtime: its name and description. Bind it to the
 * role; the returned callable injects the role's ID.
 *
 * The host gets its own Machine to Machine application with the
 * `read:roles` scope on the Management API (see `Auth0Bindings`). Auth0
 * scopes are tenant-wide per object type: the token can read every role in
 * the tenant, not only the bound one. The binding only calls for the bound
 * one.
 *
 * ### Reading a role
 * **Example:** Read the bound role from a Worker
 * ```typescript
 * const Admin = yield* Auth0.Role("Admin", { description: "Administrators" });
 *
 * Effect.gen(function* () {
 *   const getRole = yield* Auth0.GetRole(Admin);
 *   return {
 *     fetch: Effect.gen(function* () {
 *       const role = yield* getRole();
 *       return yield* HttpServerResponse.json({ name: role.name });
 *     }).pipe(Effect.orDie),
 *   };
 * }).pipe(Effect.provide(Auth0.GetRoleHttp));
 * ```
 *
 * @binding
 * @product User Management
 */
export interface GetRole extends Binding.Service<
  GetRole,
  "Auth0.GetRole",
  (
    role: Role,
  ) => Effect.Effect<
    () => Effect.Effect<auth0.GetRoleResponseContent, auth0.GetRoleError, RuntimeContext>
  >
> {}

export const GetRole = Binding.Service<GetRole>("Auth0.GetRole");

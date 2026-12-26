import type * as auth0 from "@distilled.cloud/auth0";
import * as Binding from "alchemy/Binding";
import type * as Effect from "effect/Effect";
import type { OperationClient } from "./internal/OperationClient.ts";

/** The runtime client of {@link ListUserEffectiveRoles}. */
export type ListUserEffectiveRolesClient = OperationClient<
  typeof auth0.getUserEffectiveRoles,
  never
>;

/**
 * List the roles for a user with sources: directly assigned or through group
 * membership. Retrieve detailed list of effective roles for a user,
 * including roles assigned directly and through group memberships.
 *
 * It is tenant-level: bind it with no resource and pass the whole request.
 * The client also has `.pages` and `.items`, which stream every page of the
 * result as it is read.
 *
 * The host gets its own Machine to Machine application with the
 * `read:user_effective_roles` scope on the Management API (see
 * `Auth0Bindings`). Auth0 scopes are tenant-wide per object type: the token
 * is not limited to one object.
 *
 * Calls `GET /users/{id}/effective-roles`. The request and response are the
 * Management API's, as `@distilled.cloud/auth0` types them
 * (`GetUserEffectiveRolesRequest`).
 *
 * ### List user effective roles
 * **Example:** From a Worker
 * ```typescript
 * Effect.gen(function* () {
 *   const listUserEffectiveRoles = yield* Auth0.ListUserEffectiveRoles();
 *   return {
 *     fetch: Effect.gen(function* () {
 *       const result = yield* listUserEffectiveRoles({ id: "auth0|5f7c8ec7c33c6c004bbafe82" });
 *       return yield* HttpServerResponse.json(result ?? {});
 *     }).pipe(Effect.orDie),
 *   };
 * }).pipe(Effect.provide(Auth0.ListUserEffectiveRolesHttp));
 * ```
 *
 * @binding
 * @product User Management
 */
export interface ListUserEffectiveRoles extends Binding.Service<
  ListUserEffectiveRoles,
  "Auth0.ListUserEffectiveRoles",
  () => Effect.Effect<ListUserEffectiveRolesClient>
> {}

export const ListUserEffectiveRoles = Binding.Service<ListUserEffectiveRoles>(
  "Auth0.ListUserEffectiveRoles",
);

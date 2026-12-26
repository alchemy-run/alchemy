import type * as auth0 from "@distilled.cloud/auth0";
import * as Binding from "alchemy/Binding";
import type * as Effect from "effect/Effect";
import type { OperationClient } from "./internal/OperationClient.ts";

/** The runtime client of {@link ListUserEffectivePermissions}. */
export type ListUserEffectivePermissionsClient = OperationClient<
  typeof auth0.getUserEffectivePermissions,
  never
>;

/**
 * List the permissions assigned to a user directly or through roles or
 * groups. Returns the list of effective permissions for a user, taking into
 * account permissions granted directly to the user, as well as those
 * inherited through roles and group memberships.
 *
 * It is tenant-level: bind it with no resource and pass the whole request.
 * The client also has `.pages` and `.items`, which stream every page of the
 * result as it is read.
 *
 * The host gets its own Machine to Machine application with the
 * `read:user_effective_permissions` scope on the Management API (see
 * `Auth0Bindings`). Auth0 scopes are tenant-wide per object type: the token
 * is not limited to one object.
 *
 * Calls `GET /users/{id}/effective-permissions`. The request and response
 * are the Management API's, as `@distilled.cloud/auth0` types them
 * (`GetUserEffectivePermissionsRequest`).
 *
 * ### List user effective permissions
 * **Example:** From a Worker
 * ```typescript
 * Effect.gen(function* () {
 *   const listUserEffectivePermissions = yield* Auth0.ListUserEffectivePermissions();
 *   return {
 *     fetch: Effect.gen(function* () {
 *       const result = yield* listUserEffectivePermissions({
 *         id: "auth0|5f7c8ec7c33c6c004bbafe82",
 *         resource_server_identifier: "https://api.example.com",
 *       });
 *       return yield* HttpServerResponse.json(result ?? {});
 *     }).pipe(Effect.orDie),
 *   };
 * }).pipe(Effect.provide(Auth0.ListUserEffectivePermissionsHttp));
 * ```
 *
 * @binding
 * @product User Management
 */
export interface ListUserEffectivePermissions extends Binding.Service<
  ListUserEffectivePermissions,
  "Auth0.ListUserEffectivePermissions",
  () => Effect.Effect<ListUserEffectivePermissionsClient>
> {}

export const ListUserEffectivePermissions = Binding.Service<ListUserEffectivePermissions>(
  "Auth0.ListUserEffectivePermissions",
);

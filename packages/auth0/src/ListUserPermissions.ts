import type * as auth0 from "@distilled.cloud/auth0";
import * as Binding from "alchemy/Binding";
import type * as Effect from "effect/Effect";
import type { OperationClient } from "./internal/OperationClient.ts";

/** The runtime client of {@link ListUserPermissions}. */
export type ListUserPermissionsClient = OperationClient<typeof auth0.getPermissions, never>;

/**
 * Get a User's Permissions. Retrieve all permissions associated with the
 * user.
 *
 * It is tenant-level: bind it with no resource and pass the whole request.
 * The client also has `.pages` and `.items`, which stream every page of the
 * result as it is read.
 *
 * The host gets its own Machine to Machine application with the `read:users`
 * scope on the Management API (see `Auth0Bindings`). Auth0 scopes are
 * tenant-wide per object type: the token is not limited to one object.
 *
 * Calls `GET /users/{id}/permissions`. The request and response are the
 * Management API's, as `@distilled.cloud/auth0` types them
 * (`GetPermissionsRequest`).
 *
 * ### List user permissions
 * **Example:** From a Worker
 * ```typescript
 * Effect.gen(function* () {
 *   const listUserPermissions = yield* Auth0.ListUserPermissions();
 *   return {
 *     fetch: Effect.gen(function* () {
 *       const result = yield* listUserPermissions({ id: "auth0|5f7c8ec7c33c6c004bbafe82" });
 *       return yield* HttpServerResponse.json(result ?? {});
 *     }).pipe(Effect.orDie),
 *   };
 * }).pipe(Effect.provide(Auth0.ListUserPermissionsHttp));
 * ```
 *
 * @binding
 * @product User Management
 */
export interface ListUserPermissions extends Binding.Service<
  ListUserPermissions,
  "Auth0.ListUserPermissions",
  () => Effect.Effect<ListUserPermissionsClient>
> {}

export const ListUserPermissions = Binding.Service<ListUserPermissions>(
  "Auth0.ListUserPermissions",
);

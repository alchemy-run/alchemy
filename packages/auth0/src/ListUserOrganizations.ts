import type * as auth0 from "@distilled.cloud/auth0";
import * as Binding from "alchemy/Binding";
import type * as Effect from "effect/Effect";
import type { OperationClient } from "./internal/OperationClient.ts";

/** The runtime client of {@link ListUserOrganizations}. */
export type ListUserOrganizationsClient = OperationClient<typeof auth0.getUserOrganizations, never>;

/**
 * List user's organizations. Retrieve list of the specified user's current
 * Organization memberships. User must be specified by user ID. For more
 * information, review [Auth0
 * Organizations](https://auth0.com/docs/manage-users/organizations).
 *
 * It is tenant-level: bind it with no resource and pass the whole request.
 * The client also has `.pages` and `.items`, which stream every page of the
 * result as it is read.
 *
 * The host gets its own Machine to Machine application with the
 * `read:organizations` scope on the Management API (see `Auth0Bindings`).
 * Auth0 scopes are tenant-wide per object type: the token is not limited to
 * one object.
 *
 * Calls `GET /users/{id}/organizations`. The request and response are the
 * Management API's, as `@distilled.cloud/auth0` types them
 * (`GetUserOrganizationsRequest`).
 *
 * ### List user organizations
 * **Example:** From a Worker
 * ```typescript
 * Effect.gen(function* () {
 *   const listUserOrganizations = yield* Auth0.ListUserOrganizations();
 *   return {
 *     fetch: Effect.gen(function* () {
 *       const result = yield* listUserOrganizations({ id: "auth0|5f7c8ec7c33c6c004bbafe82" });
 *       return yield* HttpServerResponse.json(result ?? {});
 *     }).pipe(Effect.orDie),
 *   };
 * }).pipe(Effect.provide(Auth0.ListUserOrganizationsHttp));
 * ```
 *
 * @binding
 * @product User Management
 */
export interface ListUserOrganizations extends Binding.Service<
  ListUserOrganizations,
  "Auth0.ListUserOrganizations",
  () => Effect.Effect<ListUserOrganizationsClient>
> {}

export const ListUserOrganizations = Binding.Service<ListUserOrganizations>(
  "Auth0.ListUserOrganizations",
);

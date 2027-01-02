import type * as auth0 from "@distilled.cloud/auth0";
import * as Binding from "alchemy/Binding";
import type * as Effect from "effect/Effect";
import type { OperationClient } from "./internal/OperationClient.ts";
import type { Organization } from "./Organization.ts";

/** The runtime client of {@link AddOrganizationMembers}. */
export type AddOrganizationMembersClient = OperationClient<typeof auth0.postMembers, "id">;

/**
 * Add members to an organization. Set one or more existing users as members
 * of a specific
 * [Organization](https://auth0.com/docs/manage-users/organizations).
 *
 * Bind it to the organization; the returned client fills `id` with the
 * organization's ID and takes the rest of the request.
 *
 * The host gets its own Machine to Machine application with the
 * `create:organization_members` scope on the Management API (see
 * `Auth0Bindings`). Auth0 scopes are tenant-wide per object type: the token
 * is not limited to one object.
 *
 * Calls `POST /organizations/{id}/members`. The request and response are the
 * Management API's, as `@distilled.cloud/auth0` types them
 * (`PostMembersRequest`).
 *
 * ### Add organization members
 * **Example:** From a Worker
 * ```typescript
 * Effect.gen(function* () {
 *   const addOrganizationMembers = yield* Auth0.AddOrganizationMembers(MyOrganization);
 *   return {
 *     fetch: Effect.gen(function* () {
 *       const result = yield* addOrganizationMembers({ members: ["auth0|5f7c8ec7c33c6c004bbafe82"] });
 *       return yield* HttpServerResponse.json(result ?? {});
 *     }).pipe(Effect.orDie),
 *   };
 * }).pipe(Effect.provide(Auth0.AddOrganizationMembersHttp));
 * ```
 *
 * @binding
 * @product Organizations
 */
export interface AddOrganizationMembers extends Binding.Service<
  AddOrganizationMembers,
  "Auth0.AddOrganizationMembers",
  (organization: Organization) => Effect.Effect<AddOrganizationMembersClient>
> {}

export const AddOrganizationMembers = Binding.Service<AddOrganizationMembers>(
  "Auth0.AddOrganizationMembers",
);

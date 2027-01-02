import type * as auth0 from "@distilled.cloud/auth0";
import * as Binding from "alchemy/Binding";
import type * as Effect from "effect/Effect";
import type { OperationClient } from "./internal/OperationClient.ts";
import type { Organization } from "./Organization.ts";

/** The runtime client of {@link RemoveOrganizationMembers}. */
export type RemoveOrganizationMembersClient = OperationClient<typeof auth0.deleteMembers, "id">;

/**
 * Delete members from an organization.
 *
 * Bind it to the organization; the returned client fills `id` with the
 * organization's ID and takes the rest of the request.
 *
 * The host gets its own Machine to Machine application with the
 * `delete:organization_members` scope on the Management API (see
 * `Auth0Bindings`). Auth0 scopes are tenant-wide per object type: the token
 * is not limited to one object.
 *
 * Calls `DELETE /organizations/{id}/members`. The request and response are
 * the Management API's, as `@distilled.cloud/auth0` types them
 * (`DeleteMembersRequest`).
 *
 * ### Remove organization members
 * **Example:** From a Worker
 * ```typescript
 * Effect.gen(function* () {
 *   const removeOrganizationMembers = yield* Auth0.RemoveOrganizationMembers(MyOrganization);
 *   return {
 *     fetch: Effect.gen(function* () {
 *       const result = yield* removeOrganizationMembers({ members: ["auth0|5f7c8ec7c33c6c004bbafe82"] });
 *       return yield* HttpServerResponse.json(result ?? {});
 *     }).pipe(Effect.orDie),
 *   };
 * }).pipe(Effect.provide(Auth0.RemoveOrganizationMembersHttp));
 * ```
 *
 * @binding
 * @product Organizations
 */
export interface RemoveOrganizationMembers extends Binding.Service<
  RemoveOrganizationMembers,
  "Auth0.RemoveOrganizationMembers",
  (organization: Organization) => Effect.Effect<RemoveOrganizationMembersClient>
> {}

export const RemoveOrganizationMembers = Binding.Service<RemoveOrganizationMembers>(
  "Auth0.RemoveOrganizationMembers",
);

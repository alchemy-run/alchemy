import type * as auth0 from "@distilled.cloud/auth0";
import * as Binding from "alchemy/Binding";
import type * as Effect from "effect/Effect";
import type { OperationClient } from "./internal/OperationClient.ts";

/** The runtime client of {@link ListGroupMembers}. */
export type ListGroupMembersClient = OperationClient<typeof auth0.getGroupMembers, never>;

/**
 * Get Group Members. List all users that are a member of this group.
 *
 * It is tenant-level: bind it with no resource and pass the whole request.
 * The client also has `.pages` and `.items`, which stream every page of the
 * result as it is read.
 *
 * The host gets its own Machine to Machine application with the
 * `read:group_members` scope on the Management API (see `Auth0Bindings`).
 * Auth0 scopes are tenant-wide per object type: the token is not limited to
 * one object.
 *
 * Calls `GET /groups/{id}/members`. The request and response are the
 * Management API's, as `@distilled.cloud/auth0` types them
 * (`GetGroupMembersRequest`).
 *
 * ### List group members
 * **Example:** From a Worker
 * ```typescript
 * Effect.gen(function* () {
 *   const listGroupMembers = yield* Auth0.ListGroupMembers();
 *   return {
 *     fetch: Effect.gen(function* () {
 *       const result = yield* listGroupMembers({ id: "grp_3KbcfsfcwV9XMR8yNBfDFP" });
 *       return yield* HttpServerResponse.json(result ?? {});
 *     }).pipe(Effect.orDie),
 *   };
 * }).pipe(Effect.provide(Auth0.ListGroupMembersHttp));
 * ```
 *
 * @binding
 * @product User Management
 */
export interface ListGroupMembers extends Binding.Service<
  ListGroupMembers,
  "Auth0.ListGroupMembers",
  () => Effect.Effect<ListGroupMembersClient>
> {}

export const ListGroupMembers = Binding.Service<ListGroupMembers>("Auth0.ListGroupMembers");

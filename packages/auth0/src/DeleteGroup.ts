import type * as auth0 from "@distilled.cloud/auth0";
import * as Binding from "alchemy/Binding";
import type * as Effect from "effect/Effect";
import type { OperationClient } from "./internal/OperationClient.ts";

/** The runtime client of {@link DeleteGroup}. */
export type DeleteGroupClient = OperationClient<typeof auth0.deleteGroup, never>;

/**
 * Delete a Group. Delete a group by its ID.
 *
 * It is tenant-level: bind it with no resource and pass the whole request.
 *
 * The host gets its own Machine to Machine application with the
 * `delete:groups` scope on the Management API (see `Auth0Bindings`). Auth0
 * scopes are tenant-wide per object type: the token is not limited to one
 * object.
 *
 * Calls `DELETE /groups/{id}`. The request and response are the Management
 * API's, as `@distilled.cloud/auth0` types them (`DeleteGroupRequest`).
 *
 * ### Delete group
 * **Example:** From a Worker
 * ```typescript
 * Effect.gen(function* () {
 *   const deleteGroup = yield* Auth0.DeleteGroup();
 *   return {
 *     fetch: Effect.gen(function* () {
 *       const result = yield* deleteGroup({ id: "grp_3KbcfsfcwV9XMR8yNBfDFP" });
 *       return yield* HttpServerResponse.json(result ?? {});
 *     }).pipe(Effect.orDie),
 *   };
 * }).pipe(Effect.provide(Auth0.DeleteGroupHttp));
 * ```
 *
 * @binding
 * @product User Management
 */
export interface DeleteGroup extends Binding.Service<
  DeleteGroup,
  "Auth0.DeleteGroup",
  () => Effect.Effect<DeleteGroupClient>
> {}

export const DeleteGroup = Binding.Service<DeleteGroup>("Auth0.DeleteGroup");

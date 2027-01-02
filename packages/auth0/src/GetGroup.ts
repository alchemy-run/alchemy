import type * as auth0 from "@distilled.cloud/auth0";
import * as Binding from "alchemy/Binding";
import type * as Effect from "effect/Effect";
import type { OperationClient } from "./internal/OperationClient.ts";

/** The runtime client of {@link GetGroup}. */
export type GetGroupClient = OperationClient<typeof auth0.getGroup, never>;

/**
 * Get a Group. Retrieve a group by its ID.
 *
 * It is tenant-level: bind it with no resource and pass the whole request.
 *
 * The host gets its own Machine to Machine application with the
 * `read:groups` scope on the Management API (see `Auth0Bindings`). Auth0
 * scopes are tenant-wide per object type: the token is not limited to one
 * object.
 *
 * Calls `GET /groups/{id}`. The request and response are the Management
 * API's, as `@distilled.cloud/auth0` types them (`GetGroupRequest`).
 *
 * ### Get group
 * **Example:** From a Worker
 * ```typescript
 * Effect.gen(function* () {
 *   const getGroup = yield* Auth0.GetGroup();
 *   return {
 *     fetch: Effect.gen(function* () {
 *       const result = yield* getGroup({ id: "grp_3KbcfsfcwV9XMR8yNBfDFP" });
 *       return yield* HttpServerResponse.json(result ?? {});
 *     }).pipe(Effect.orDie),
 *   };
 * }).pipe(Effect.provide(Auth0.GetGroupHttp));
 * ```
 *
 * @binding
 * @product User Management
 */
export interface GetGroup extends Binding.Service<
  GetGroup,
  "Auth0.GetGroup",
  () => Effect.Effect<GetGroupClient>
> {}

export const GetGroup = Binding.Service<GetGroup>("Auth0.GetGroup");

import type * as auth0 from "@distilled.cloud/auth0";
import * as Binding from "alchemy/Binding";
import type * as Effect from "effect/Effect";
import type { OperationClient } from "./internal/OperationClient.ts";

/** The runtime client of {@link ListGroups}. */
export type ListGroupsClient = OperationClient<typeof auth0.getGroups, never>;

/**
 * Get all Groups. List all groups in your tenant.
 *
 * It is tenant-level: bind it with no resource and pass the whole request.
 * The client also has `.pages` and `.items`, which stream every page of the
 * result as it is read.
 *
 * The host gets its own Machine to Machine application with the
 * `read:groups` scope on the Management API (see `Auth0Bindings`). Auth0
 * scopes are tenant-wide per object type: the token is not limited to one
 * object.
 *
 * Calls `GET /groups`. The request and response are the Management API's, as
 * `@distilled.cloud/auth0` types them (`GetGroupsRequest`).
 *
 * ### List groups
 * **Example:** From a Worker
 * ```typescript
 * Effect.gen(function* () {
 *   const listGroups = yield* Auth0.ListGroups();
 *   return {
 *     fetch: Effect.gen(function* () {
 *       const result = yield* listGroups();
 *       return yield* HttpServerResponse.json(result ?? {});
 *     }).pipe(Effect.orDie),
 *   };
 * }).pipe(Effect.provide(Auth0.ListGroupsHttp));
 * ```
 *
 * @binding
 * @product User Management
 */
export interface ListGroups extends Binding.Service<
  ListGroups,
  "Auth0.ListGroups",
  () => Effect.Effect<ListGroupsClient>
> {}

export const ListGroups = Binding.Service<ListGroups>("Auth0.ListGroups");

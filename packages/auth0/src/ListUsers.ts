import type * as auth0 from "@distilled.cloud/auth0";
import * as Binding from "alchemy/Binding";
import type * as Effect from "effect/Effect";
import type { OperationClient } from "./internal/OperationClient.ts";

/** The runtime client of {@link ListUsers}. */
export type ListUsersClient = OperationClient<typeof auth0.getUsers, never>;

/**
 * List or Search Users. This endpoint retrieves details of users. It's best
 * suited to interactive, best-effort search and lookups where slightly stale
 * results are acceptable.
 *
 * It is tenant-level: bind it with no resource and pass the whole request.
 * The client also has `.pages` and `.items`, which stream every page of the
 * result as it is read.
 *
 * The host gets its own Machine to Machine application with the `read:users`
 * scope on the Management API (see `Auth0Bindings`). Auth0 scopes are
 * tenant-wide per object type: the token is not limited to one object.
 *
 * Calls `GET /users`. The request and response are the Management API's, as
 * `@distilled.cloud/auth0` types them (`GetUsersRequest`).
 *
 * ### List users
 * **Example:** From a Worker
 * ```typescript
 * Effect.gen(function* () {
 *   const listUsers = yield* Auth0.ListUsers();
 *   return {
 *     fetch: Effect.gen(function* () {
 *       const result = yield* listUsers();
 *       return yield* HttpServerResponse.json(result ?? {});
 *     }).pipe(Effect.orDie),
 *   };
 * }).pipe(Effect.provide(Auth0.ListUsersHttp));
 * ```
 *
 * @binding
 * @product User Management
 */
export interface ListUsers extends Binding.Service<
  ListUsers,
  "Auth0.ListUsers",
  () => Effect.Effect<ListUsersClient>
> {}

export const ListUsers = Binding.Service<ListUsers>("Auth0.ListUsers");

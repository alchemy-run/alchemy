import type * as auth0 from "@distilled.cloud/auth0";
import * as Binding from "alchemy/Binding";
import type * as Effect from "effect/Effect";
import type { OperationClient } from "./internal/OperationClient.ts";

/** The runtime client of {@link GetUser}. */
export type GetUserClient = OperationClient<typeof auth0.getUser, never>;

/**
 * Get a User. Retrieve user details. A list of fields to include or exclude
 * may also be specified. For more information, see [Retrieve Users with the
 * Get Users
 * Endpoint](https://auth0.com/docs/manage-users/user-search/retrieve-users-with-get-users-endpoint).
 *
 * It is tenant-level: bind it with no resource and pass the whole request.
 *
 * The host gets its own Machine to Machine application with the `read:users`
 * scope on the Management API (see `Auth0Bindings`). Auth0 scopes are
 * tenant-wide per object type: the token is not limited to one object.
 *
 * Calls `GET /users/{id}`. The request and response are the Management
 * API's, as `@distilled.cloud/auth0` types them (`GetUserRequest`).
 *
 * ### Get user
 * **Example:** From a Worker
 * ```typescript
 * Effect.gen(function* () {
 *   const getUser = yield* Auth0.GetUser();
 *   return {
 *     fetch: Effect.gen(function* () {
 *       const result = yield* getUser({ id: "auth0|5f7c8ec7c33c6c004bbafe82" });
 *       return yield* HttpServerResponse.json(result ?? {});
 *     }).pipe(Effect.orDie),
 *   };
 * }).pipe(Effect.provide(Auth0.GetUserHttp));
 * ```
 *
 * @binding
 * @product User Management
 */
export interface GetUser extends Binding.Service<
  GetUser,
  "Auth0.GetUser",
  () => Effect.Effect<GetUserClient>
> {}

export const GetUser = Binding.Service<GetUser>("Auth0.GetUser");

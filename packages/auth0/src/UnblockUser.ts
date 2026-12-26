import type * as auth0 from "@distilled.cloud/auth0";
import * as Binding from "alchemy/Binding";
import type * as Effect from "effect/Effect";
import type { OperationClient } from "./internal/OperationClient.ts";

/** The runtime client of {@link UnblockUser}. */
export type UnblockUserClient = OperationClient<typeof auth0.deleteUserBlock, never>;

/**
 * Unblock a user. Remove all [Brute-force
 * Protection](https://auth0.com/docs/secure/attack-protection/brute-force-protection)
 * blocks for the user with the given ID.
 *
 * It is tenant-level: bind it with no resource and pass the whole request.
 *
 * The host gets its own Machine to Machine application with the
 * `update:users` scope on the Management API (see `Auth0Bindings`). Auth0
 * scopes are tenant-wide per object type: the token is not limited to one
 * object.
 *
 * Calls `DELETE /user-blocks/{id}`. The request and response are the
 * Management API's, as `@distilled.cloud/auth0` types them
 * (`DeleteUserBlockRequest`).
 *
 * ### Unblock user
 * **Example:** From a Worker
 * ```typescript
 * Effect.gen(function* () {
 *   const unblockUser = yield* Auth0.UnblockUser();
 *   return {
 *     fetch: Effect.gen(function* () {
 *       const result = yield* unblockUser({ id: "auth0|5f7c8ec7c33c6c004bbafe82" });
 *       return yield* HttpServerResponse.json(result ?? {});
 *     }).pipe(Effect.orDie),
 *   };
 * }).pipe(Effect.provide(Auth0.UnblockUserHttp));
 * ```
 *
 * @binding
 * @product Attack Protection
 */
export interface UnblockUser extends Binding.Service<
  UnblockUser,
  "Auth0.UnblockUser",
  () => Effect.Effect<UnblockUserClient>
> {}

export const UnblockUser = Binding.Service<UnblockUser>("Auth0.UnblockUser");

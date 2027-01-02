import type * as auth0 from "@distilled.cloud/auth0";
import * as Binding from "alchemy/Binding";
import type * as Effect from "effect/Effect";
import type { OperationClient } from "./internal/OperationClient.ts";

/** The runtime client of {@link GetUserBlocks}. */
export type GetUserBlocksClient = OperationClient<typeof auth0.getUserBlock, never>;

/**
 * Get a user's blocks. Retrieve details of all [Brute-force
 * Protection](https://auth0.com/docs/secure/attack-protection/brute-force-protection)
 * blocks for the user with the given ID.
 *
 * It is tenant-level: bind it with no resource and pass the whole request.
 *
 * The host gets its own Machine to Machine application with the `read:users`
 * scope on the Management API (see `Auth0Bindings`). Auth0 scopes are
 * tenant-wide per object type: the token is not limited to one object.
 *
 * Calls `GET /user-blocks/{id}`. The request and response are the Management
 * API's, as `@distilled.cloud/auth0` types them (`GetUserBlockRequest`).
 *
 * ### Get user blocks
 * **Example:** From a Worker
 * ```typescript
 * Effect.gen(function* () {
 *   const getUserBlocks = yield* Auth0.GetUserBlocks();
 *   return {
 *     fetch: Effect.gen(function* () {
 *       const result = yield* getUserBlocks({ id: "auth0|5f7c8ec7c33c6c004bbafe82" });
 *       return yield* HttpServerResponse.json(result ?? {});
 *     }).pipe(Effect.orDie),
 *   };
 * }).pipe(Effect.provide(Auth0.GetUserBlocksHttp));
 * ```
 *
 * @binding
 * @product Attack Protection
 */
export interface GetUserBlocks extends Binding.Service<
  GetUserBlocks,
  "Auth0.GetUserBlocks",
  () => Effect.Effect<GetUserBlocksClient>
> {}

export const GetUserBlocks = Binding.Service<GetUserBlocks>("Auth0.GetUserBlocks");

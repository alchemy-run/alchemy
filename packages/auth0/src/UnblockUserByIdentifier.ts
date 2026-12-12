import type * as auth0 from "@distilled.cloud/auth0";
import * as Binding from "alchemy/Binding";
import type * as Effect from "effect/Effect";
import type { OperationClient } from "./internal/OperationClient.ts";

/** The runtime client of {@link UnblockUserByIdentifier}. */
export type UnblockUserByIdentifierClient = OperationClient<typeof auth0.deleteUserBlocks, never>;

/**
 * Unblock by identifier. Remove all [Brute-force
 * Protection](https://auth0.com/docs/secure/attack-protection/brute-force-protection)
 * blocks for the user with the given identifier (username, phone number, or
 * email).
 *
 * It is tenant-level: bind it with no resource and pass the whole request.
 *
 * The host gets its own Machine to Machine application with the
 * `update:users` scope on the Management API (see `Auth0Bindings`). Auth0
 * scopes are tenant-wide per object type: the token is not limited to one
 * object.
 *
 * Calls `DELETE /user-blocks`. The request and response are the Management
 * API's, as `@distilled.cloud/auth0` types them (`DeleteUserBlocksRequest`).
 *
 * ### Unblock user by identifier
 * **Example:** From a Worker
 * ```typescript
 * Effect.gen(function* () {
 *   const unblockUserByIdentifier = yield* Auth0.UnblockUserByIdentifier();
 *   return {
 *     fetch: Effect.gen(function* () {
 *       const result = yield* unblockUserByIdentifier({ identifier: "jane@example.com" });
 *       return yield* HttpServerResponse.json(result ?? {});
 *     }).pipe(Effect.orDie),
 *   };
 * }).pipe(Effect.provide(Auth0.UnblockUserByIdentifierHttp));
 * ```
 *
 * @binding
 * @product Attack Protection
 */
export interface UnblockUserByIdentifier extends Binding.Service<
  UnblockUserByIdentifier,
  "Auth0.UnblockUserByIdentifier",
  () => Effect.Effect<UnblockUserByIdentifierClient>
> {}

export const UnblockUserByIdentifier = Binding.Service<UnblockUserByIdentifier>(
  "Auth0.UnblockUserByIdentifier",
);

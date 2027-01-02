import type * as auth0 from "@distilled.cloud/auth0";
import * as Binding from "alchemy/Binding";
import type * as Effect from "effect/Effect";
import type { OperationClient } from "./internal/OperationClient.ts";

/** The runtime client of {@link GetUserBlocksByIdentifier}. */
export type GetUserBlocksByIdentifierClient = OperationClient<typeof auth0.getUserBlocks, never>;

/**
 * Get blocks by identifier. Retrieve details of all [Brute-force
 * Protection](https://auth0.com/docs/secure/attack-protection/brute-force-protection)
 * blocks for a user with the given identifier (username, phone number, or
 * email).
 *
 * It is tenant-level: bind it with no resource and pass the whole request.
 *
 * The host gets its own Machine to Machine application with the `read:users`
 * scope on the Management API (see `Auth0Bindings`). Auth0 scopes are
 * tenant-wide per object type: the token is not limited to one object.
 *
 * Calls `GET /user-blocks`. The request and response are the Management
 * API's, as `@distilled.cloud/auth0` types them (`GetUserBlocksRequest`).
 *
 * ### Get user blocks by identifier
 * **Example:** From a Worker
 * ```typescript
 * Effect.gen(function* () {
 *   const getUserBlocksByIdentifier = yield* Auth0.GetUserBlocksByIdentifier();
 *   return {
 *     fetch: Effect.gen(function* () {
 *       const result = yield* getUserBlocksByIdentifier({ identifier: "jane@example.com" });
 *       return yield* HttpServerResponse.json(result ?? {});
 *     }).pipe(Effect.orDie),
 *   };
 * }).pipe(Effect.provide(Auth0.GetUserBlocksByIdentifierHttp));
 * ```
 *
 * @binding
 * @product Attack Protection
 */
export interface GetUserBlocksByIdentifier extends Binding.Service<
  GetUserBlocksByIdentifier,
  "Auth0.GetUserBlocksByIdentifier",
  () => Effect.Effect<GetUserBlocksByIdentifierClient>
> {}

export const GetUserBlocksByIdentifier = Binding.Service<GetUserBlocksByIdentifier>(
  "Auth0.GetUserBlocksByIdentifier",
);

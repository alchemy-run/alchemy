import type * as auth0 from "@distilled.cloud/auth0";
import * as Binding from "alchemy/Binding";
import type * as Effect from "effect/Effect";
import type { OperationClient } from "./internal/OperationClient.ts";

/** The runtime client of {@link ListGrants}. */
export type ListGrantsClient = OperationClient<typeof auth0.getGrants, never>;

/**
 * Get grants. Retrieve the
 * [grants](https://auth0.com/docs/api-auth/which-oauth-flow-to-use)
 * associated with your account.
 *
 * It is tenant-level: bind it with no resource and pass the whole request.
 * The client also has `.pages` and `.items`, which stream every page of the
 * result as it is read.
 *
 * The host gets its own Machine to Machine application with the
 * `read:grants` scope on the Management API (see `Auth0Bindings`). Auth0
 * scopes are tenant-wide per object type: the token is not limited to one
 * object.
 *
 * Calls `GET /grants`. The request and response are the Management API's, as
 * `@distilled.cloud/auth0` types them (`GetGrantsRequest`).
 *
 * ### List grants
 * **Example:** From a Worker
 * ```typescript
 * Effect.gen(function* () {
 *   const listGrants = yield* Auth0.ListGrants();
 *   return {
 *     fetch: Effect.gen(function* () {
 *       const result = yield* listGrants({ user_id: "auth0|5f7c8ec7c33c6c004bbafe82" });
 *       return yield* HttpServerResponse.json(result ?? {});
 *     }).pipe(Effect.orDie),
 *   };
 * }).pipe(Effect.provide(Auth0.ListGrantsHttp));
 * ```
 *
 * @binding
 * @product User Management
 */
export interface ListGrants extends Binding.Service<
  ListGrants,
  "Auth0.ListGrants",
  () => Effect.Effect<ListGrantsClient>
> {}

export const ListGrants = Binding.Service<ListGrants>("Auth0.ListGrants");

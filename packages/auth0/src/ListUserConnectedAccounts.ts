import type * as auth0 from "@distilled.cloud/auth0";
import * as Binding from "alchemy/Binding";
import type * as Effect from "effect/Effect";
import type { OperationClient } from "./internal/OperationClient.ts";

/** The runtime client of {@link ListUserConnectedAccounts}. */
export type ListUserConnectedAccountsClient = OperationClient<
  typeof auth0.getConnectedAccounts,
  never
>;

/**
 * Get a User's Connected Accounts. Retrieve all connected accounts
 * associated with the user.
 *
 * It is tenant-level: bind it with no resource and pass the whole request.
 * The client also has `.pages` and `.items`, which stream every page of the
 * result as it is read.
 *
 * The host gets its own Machine to Machine application with the `read:users`
 * scope on the Management API (see `Auth0Bindings`). Auth0 scopes are
 * tenant-wide per object type: the token is not limited to one object.
 *
 * Calls `GET /users/{id}/connected-accounts`. The request and response are
 * the Management API's, as `@distilled.cloud/auth0` types them
 * (`GetConnectedAccountsRequest`).
 *
 * ### List user connected accounts
 * **Example:** From a Worker
 * ```typescript
 * Effect.gen(function* () {
 *   const listUserConnectedAccounts = yield* Auth0.ListUserConnectedAccounts();
 *   return {
 *     fetch: Effect.gen(function* () {
 *       const result = yield* listUserConnectedAccounts({ id: "auth0|5f7c8ec7c33c6c004bbafe82" });
 *       return yield* HttpServerResponse.json(result ?? {});
 *     }).pipe(Effect.orDie),
 *   };
 * }).pipe(Effect.provide(Auth0.ListUserConnectedAccountsHttp));
 * ```
 *
 * @binding
 * @product User Management
 */
export interface ListUserConnectedAccounts extends Binding.Service<
  ListUserConnectedAccounts,
  "Auth0.ListUserConnectedAccounts",
  () => Effect.Effect<ListUserConnectedAccountsClient>
> {}

export const ListUserConnectedAccounts = Binding.Service<ListUserConnectedAccounts>(
  "Auth0.ListUserConnectedAccounts",
);

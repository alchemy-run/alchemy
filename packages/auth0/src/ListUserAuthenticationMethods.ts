import type * as auth0 from "@distilled.cloud/auth0";
import * as Binding from "alchemy/Binding";
import type * as Effect from "effect/Effect";
import type { OperationClient } from "./internal/OperationClient.ts";

/** The runtime client of {@link ListUserAuthenticationMethods}. */
export type ListUserAuthenticationMethodsClient = OperationClient<
  typeof auth0.getAuthenticationMethods,
  never
>;

/**
 * Get a list of authentication methods. Retrieve detailed list of
 * authentication methods associated with a specified user.
 *
 * It is tenant-level: bind it with no resource and pass the whole request.
 * The client also has `.pages` and `.items`, which stream every page of the
 * result as it is read.
 *
 * The host gets its own Machine to Machine application with the
 * `read:authentication_methods` scope on the Management API (see
 * `Auth0Bindings`). Auth0 scopes are tenant-wide per object type: the token
 * is not limited to one object.
 *
 * Calls `GET /users/{id}/authentication-methods`. The request and response
 * are the Management API's, as `@distilled.cloud/auth0` types them
 * (`GetAuthenticationMethodsRequest`).
 *
 * ### List user authentication methods
 * **Example:** From a Worker
 * ```typescript
 * Effect.gen(function* () {
 *   const listUserAuthenticationMethods = yield* Auth0.ListUserAuthenticationMethods();
 *   return {
 *     fetch: Effect.gen(function* () {
 *       const result = yield* listUserAuthenticationMethods({ id: "auth0|5f7c8ec7c33c6c004bbafe82" });
 *       return yield* HttpServerResponse.json(result ?? {});
 *     }).pipe(Effect.orDie),
 *   };
 * }).pipe(Effect.provide(Auth0.ListUserAuthenticationMethodsHttp));
 * ```
 *
 * @binding
 * @product User Management
 */
export interface ListUserAuthenticationMethods extends Binding.Service<
  ListUserAuthenticationMethods,
  "Auth0.ListUserAuthenticationMethods",
  () => Effect.Effect<ListUserAuthenticationMethodsClient>
> {}

export const ListUserAuthenticationMethods = Binding.Service<ListUserAuthenticationMethods>(
  "Auth0.ListUserAuthenticationMethods",
);

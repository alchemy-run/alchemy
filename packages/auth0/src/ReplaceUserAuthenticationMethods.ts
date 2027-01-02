import type * as auth0 from "@distilled.cloud/auth0";
import * as Binding from "alchemy/Binding";
import type * as Effect from "effect/Effect";
import type { OperationClient } from "./internal/OperationClient.ts";

/** The runtime client of {@link ReplaceUserAuthenticationMethods}. */
export type ReplaceUserAuthenticationMethodsClient = OperationClient<
  typeof auth0.putAuthenticationMethods,
  never
>;

/**
 * Update all authentication methods by replacing them with the given ones.
 * Replace the specified user <a
 * href="https://auth0.com/docs/secure/multi-factor-authentication/multi-factor-authentication-factors">
 * authentication methods</a> with supplied values.
 *
 * It is tenant-level: bind it with no resource and pass the whole request.
 *
 * The host gets its own Machine to Machine application with the
 * `update:authentication_methods` scope on the Management API (see
 * `Auth0Bindings`). Auth0 scopes are tenant-wide per object type: the token
 * is not limited to one object.
 *
 * Calls `PUT /users/{id}/authentication-methods`. The request and response
 * are the Management API's, as `@distilled.cloud/auth0` types them
 * (`PutAuthenticationMethodsRequest`).
 *
 * ### Replace user authentication methods
 * **Example:** From a Worker
 * ```typescript
 * Effect.gen(function* () {
 *   const replaceUserAuthenticationMethods = yield* Auth0.ReplaceUserAuthenticationMethods();
 *   return {
 *     fetch: Effect.gen(function* () {
 *       const result = yield* replaceUserAuthenticationMethods({
 *         id: "auth0|5f7c8ec7c33c6c004bbafe82",
 *         body: [{ type: "email", email: "jane@example.com" }],
 *       });
 *       return yield* HttpServerResponse.json(result ?? {});
 *     }).pipe(Effect.orDie),
 *   };
 * }).pipe(Effect.provide(Auth0.ReplaceUserAuthenticationMethodsHttp));
 * ```
 *
 * @binding
 * @product User Management
 */
export interface ReplaceUserAuthenticationMethods extends Binding.Service<
  ReplaceUserAuthenticationMethods,
  "Auth0.ReplaceUserAuthenticationMethods",
  () => Effect.Effect<ReplaceUserAuthenticationMethodsClient>
> {}

export const ReplaceUserAuthenticationMethods = Binding.Service<ReplaceUserAuthenticationMethods>(
  "Auth0.ReplaceUserAuthenticationMethods",
);

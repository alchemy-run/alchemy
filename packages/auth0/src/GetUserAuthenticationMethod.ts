import type * as auth0 from "@distilled.cloud/auth0";
import * as Binding from "alchemy/Binding";
import type * as Effect from "effect/Effect";
import type { OperationClient } from "./internal/OperationClient.ts";

/** The runtime client of {@link GetUserAuthenticationMethod}. */
export type GetUserAuthenticationMethodClient = OperationClient<
  typeof auth0.getAuthenticationMethodsByAuthenticationMethodId,
  never
>;

/**
 * Get an authentication method by ID.
 *
 * It is tenant-level: bind it with no resource and pass the whole request.
 *
 * The host gets its own Machine to Machine application with the
 * `read:authentication_methods` scope on the Management API (see
 * `Auth0Bindings`). Auth0 scopes are tenant-wide per object type: the token
 * is not limited to one object.
 *
 * Calls `GET /users/{id}/authentication-methods/{authentication_method_id}`.
 * The request and response are the Management API's, as
 * `@distilled.cloud/auth0` types them
 * (`GetAuthenticationMethodsByAuthenticationMethodIdRequest`).
 *
 * ### Get user authentication method
 * **Example:** From a Worker
 * ```typescript
 * Effect.gen(function* () {
 *   const getUserAuthenticationMethod = yield* Auth0.GetUserAuthenticationMethod();
 *   return {
 *     fetch: Effect.gen(function* () {
 *       const result = yield* getUserAuthenticationMethod({
 *         id: "auth0|5f7c8ec7c33c6c004bbafe82",
 *         authentication_method_id: "email|dev_0123456789abcdef",
 *       });
 *       return yield* HttpServerResponse.json(result ?? {});
 *     }).pipe(Effect.orDie),
 *   };
 * }).pipe(Effect.provide(Auth0.GetUserAuthenticationMethodHttp));
 * ```
 *
 * @binding
 * @product User Management
 */
export interface GetUserAuthenticationMethod extends Binding.Service<
  GetUserAuthenticationMethod,
  "Auth0.GetUserAuthenticationMethod",
  () => Effect.Effect<GetUserAuthenticationMethodClient>
> {}

export const GetUserAuthenticationMethod = Binding.Service<GetUserAuthenticationMethod>(
  "Auth0.GetUserAuthenticationMethod",
);

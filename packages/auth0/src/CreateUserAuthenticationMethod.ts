import type * as auth0 from "@distilled.cloud/auth0";
import * as Binding from "alchemy/Binding";
import type * as Effect from "effect/Effect";
import type { OperationClient } from "./internal/OperationClient.ts";

/** The runtime client of {@link CreateUserAuthenticationMethod}. */
export type CreateUserAuthenticationMethodClient = OperationClient<
  typeof auth0.postAuthenticationMethods,
  never
>;

/**
 * Creates an authentication method for a given user. Create an
 * authentication method. Authentication methods created via this endpoint
 * will be auto confirmed and should already have verification completed.
 *
 * It is tenant-level: bind it with no resource and pass the whole request.
 *
 * The host gets its own Machine to Machine application with the
 * `create:authentication_methods` scope on the Management API (see
 * `Auth0Bindings`). Auth0 scopes are tenant-wide per object type: the token
 * is not limited to one object.
 *
 * Calls `POST /users/{id}/authentication-methods`. The request and response
 * are the Management API's, as `@distilled.cloud/auth0` types them
 * (`PostAuthenticationMethodsRequest`).
 *
 * ### Create user authentication method
 * **Example:** From a Worker
 * ```typescript
 * Effect.gen(function* () {
 *   const createUserAuthenticationMethod = yield* Auth0.CreateUserAuthenticationMethod();
 *   return {
 *     fetch: Effect.gen(function* () {
 *       const result = yield* createUserAuthenticationMethod({
 *         id: "auth0|5f7c8ec7c33c6c004bbafe82",
 *         type: "email",
 *         email: "jane@example.com",
 *       });
 *       return yield* HttpServerResponse.json(result ?? {});
 *     }).pipe(Effect.orDie),
 *   };
 * }).pipe(Effect.provide(Auth0.CreateUserAuthenticationMethodHttp));
 * ```
 *
 * @binding
 * @product User Management
 */
export interface CreateUserAuthenticationMethod extends Binding.Service<
  CreateUserAuthenticationMethod,
  "Auth0.CreateUserAuthenticationMethod",
  () => Effect.Effect<CreateUserAuthenticationMethodClient>
> {}

export const CreateUserAuthenticationMethod = Binding.Service<CreateUserAuthenticationMethod>(
  "Auth0.CreateUserAuthenticationMethod",
);

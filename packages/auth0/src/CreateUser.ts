import type * as auth0 from "@distilled.cloud/auth0";
import * as Binding from "alchemy/Binding";
import type * as Effect from "effect/Effect";
import type { Connection } from "./Connection.ts";
import type { OperationClient } from "./internal/OperationClient.ts";

/** The runtime client of {@link CreateUser}. */
export type CreateUserClient = OperationClient<typeof auth0.createUser, "connection">;

/**
 * Create a User. Create a new user for a given
 * [database](https://auth0.com/docs/connections/database) or
 * [passwordless](https://auth0.com/docs/connections/passwordless)
 * connection.
 *
 * Bind it to the connection; the returned client fills `connection` with the
 * connection's name and takes the rest of the request. Binding also enables
 * the host's application on the connection: Auth0 creates a user only
 * through an application the connection is enabled for.
 *
 * The host gets its own Machine to Machine application with the
 * `create:users` scope on the Management API (see `Auth0Bindings`). Auth0
 * scopes are tenant-wide per object type: the token is not limited to one
 * object.
 *
 * Calls `POST /users`. The request and response are the Management API's, as
 * `@distilled.cloud/auth0` types them (`CreateUserRequest`).
 *
 * ### Create user
 * **Example:** From a Worker
 * ```typescript
 * Effect.gen(function* () {
 *   const createUser = yield* Auth0.CreateUser(MyConnection);
 *   return {
 *     fetch: Effect.gen(function* () {
 *       const result = yield* createUser({ email: "ada@example.com", password: "…" });
 *       return yield* HttpServerResponse.json(result ?? {});
 *     }).pipe(Effect.orDie),
 *   };
 * }).pipe(Effect.provide(Auth0.CreateUserHttp));
 * ```
 *
 * @binding
 * @product User Management
 */
export interface CreateUser extends Binding.Service<
  CreateUser,
  "Auth0.CreateUser",
  (connection: Connection) => Effect.Effect<CreateUserClient>
> {}

export const CreateUser = Binding.Service<CreateUser>("Auth0.CreateUser");

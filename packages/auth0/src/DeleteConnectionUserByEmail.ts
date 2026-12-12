import type * as auth0 from "@distilled.cloud/auth0";
import * as Binding from "alchemy/Binding";
import type * as Effect from "effect/Effect";
import type { Connection } from "./Connection.ts";
import type { OperationClient } from "./internal/OperationClient.ts";

/** The runtime client of {@link DeleteConnectionUserByEmail}. */
export type DeleteConnectionUserByEmailClient = OperationClient<
  typeof auth0.deleteUsersByEmail,
  "id"
>;

/**
 * Delete a connection user. Deletes a specified connection user by its email
 * (you cannot delete all users from specific connection). Currently, only
 * Database Connections are supported.
 *
 * Bind it to the connection; the returned client fills `id` with the
 * connection's ID and takes the rest of the request.
 *
 * The host gets its own Machine to Machine application with the
 * `delete:users` scope on the Management API (see `Auth0Bindings`). Auth0
 * scopes are tenant-wide per object type: the token is not limited to one
 * object.
 *
 * Calls `DELETE /connections/{id}/users`. The request and response are the
 * Management API's, as `@distilled.cloud/auth0` types them
 * (`DeleteUsersByEmailRequest`).
 *
 * ### Delete connection user by email
 * **Example:** From a Worker
 * ```typescript
 * Effect.gen(function* () {
 *   const deleteConnectionUserByEmail = yield* Auth0.DeleteConnectionUserByEmail(MyConnection);
 *   return {
 *     fetch: Effect.gen(function* () {
 *       const result = yield* deleteConnectionUserByEmail({ email: "ada@example.com" });
 *       return yield* HttpServerResponse.json(result ?? {});
 *     }).pipe(Effect.orDie),
 *   };
 * }).pipe(Effect.provide(Auth0.DeleteConnectionUserByEmailHttp));
 * ```
 *
 * @binding
 * @product Authentication
 */
export interface DeleteConnectionUserByEmail extends Binding.Service<
  DeleteConnectionUserByEmail,
  "Auth0.DeleteConnectionUserByEmail",
  (connection: Connection) => Effect.Effect<DeleteConnectionUserByEmailClient>
> {}

export const DeleteConnectionUserByEmail = Binding.Service<DeleteConnectionUserByEmail>(
  "Auth0.DeleteConnectionUserByEmail",
);

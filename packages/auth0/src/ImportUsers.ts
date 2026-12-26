import type * as auth0 from "@distilled.cloud/auth0";
import * as Binding from "alchemy/Binding";
import type * as Effect from "effect/Effect";
import type { Connection } from "./Connection.ts";
import type { OperationClient } from "./internal/OperationClient.ts";

/** The runtime client of {@link ImportUsers}. */
export type ImportUsersClient = OperationClient<typeof auth0.postUsersImports, "connection_id">;

/**
 * Create import users job. Import users from a <a
 * href="https://auth0.com/docs/users/references/bulk-import-database-schema-examples">formatted
 * file</a> into a connection via a long-running job. When importing users,
 * with or without upsert, the `email_verified` is set to `false` when the
 * email address is added or updated. Users must verify their email address.
 *
 * Bind it to the connection; the returned client fills `connection_id` with
 * the connection's ID and takes the rest of the request. Pass `users` as a
 * `Blob` or `File` holding a JSON array of users: Auth0 reads it only as a
 * file part, and refuses a plain string with "Invalid multipart payload
 * format". The response is the job: poll it with `GetJob` until its
 * `status` is `completed`.
 *
 * The host gets its own Machine to Machine application with the
 * `create:users` scope on the Management API (see `Auth0Bindings`). Auth0
 * scopes are tenant-wide per object type: the token is not limited to one
 * object.
 *
 * Calls `POST /jobs/users-imports`. The request and response are the
 * Management API's, as `@distilled.cloud/auth0` types them
 * (`PostUsersImportsRequest`).
 *
 * ### Import users
 * **Example:** From a Worker
 * ```typescript
 * Effect.gen(function* () {
 *   const importUsers = yield* Auth0.ImportUsers(MyConnection);
 *   return {
 *     fetch: Effect.gen(function* () {
 *       const users = [{ email: "jane@example.com", email_verified: true }];
 *       const result = yield* importUsers({
 *         users: new Blob([JSON.stringify(users)], { type: "application/json" }),
 *         upsert: true,
 *       });
 *       return yield* HttpServerResponse.json(result ?? {});
 *     }).pipe(Effect.orDie),
 *   };
 * }).pipe(Effect.provide(Auth0.ImportUsersHttp));
 * ```
 *
 * @binding
 * @product User Management
 */
export interface ImportUsers extends Binding.Service<
  ImportUsers,
  "Auth0.ImportUsers",
  (connection: Connection) => Effect.Effect<ImportUsersClient>
> {}

export const ImportUsers = Binding.Service<ImportUsers>("Auth0.ImportUsers");

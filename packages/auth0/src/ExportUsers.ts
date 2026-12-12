import type * as auth0 from "@distilled.cloud/auth0";
import * as Binding from "alchemy/Binding";
import type * as Effect from "effect/Effect";
import type { Connection } from "./Connection.ts";
import type { OperationClient } from "./internal/OperationClient.ts";

/** The runtime client of {@link ExportUsers}. */
export type ExportUsersClient = OperationClient<typeof auth0.postUsersExports, "connection_id">;

/**
 * Create export users job. Export all users to a file via a long-running
 * job.
 *
 * Bind it to the connection; the returned client fills `connection_id` with
 * the connection's ID and takes the rest of the request.
 *
 * The host gets its own Machine to Machine application with the `read:users`
 * scope on the Management API (see `Auth0Bindings`). Auth0 scopes are
 * tenant-wide per object type: the token is not limited to one object.
 *
 * Calls `POST /jobs/users-exports`. The request and response are the
 * Management API's, as `@distilled.cloud/auth0` types them
 * (`PostUsersExportsRequest`).
 *
 * ### Export users
 * **Example:** From a Worker
 * ```typescript
 * Effect.gen(function* () {
 *   const exportUsers = yield* Auth0.ExportUsers(MyConnection);
 *   return {
 *     fetch: Effect.gen(function* () {
 *       const result = yield* exportUsers({ format: "json" });
 *       return yield* HttpServerResponse.json(result ?? {});
 *     }).pipe(Effect.orDie),
 *   };
 * }).pipe(Effect.provide(Auth0.ExportUsersHttp));
 * ```
 *
 * @binding
 * @product User Management
 */
export interface ExportUsers extends Binding.Service<
  ExportUsers,
  "Auth0.ExportUsers",
  (connection: Connection) => Effect.Effect<ExportUsersClient>
> {}

export const ExportUsers = Binding.Service<ExportUsers>("Auth0.ExportUsers");

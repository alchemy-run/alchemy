import type * as auth0 from "@distilled.cloud/auth0";
import * as Binding from "alchemy/Binding";
import type * as Effect from "effect/Effect";
import type { OperationClient } from "./internal/OperationClient.ts";

/** The runtime client of {@link ListUserLogs}. */
export type ListUserLogsClient = OperationClient<typeof auth0.getLogsByUser, never>;

/**
 * Get user's log events. Retrieve log events for a specific user.
 *
 * It is tenant-level: bind it with no resource and pass the whole request.
 * The client also has `.pages` and `.items`, which stream every page of the
 * result as it is read.
 *
 * The host gets its own Machine to Machine application with the `read:logs`
 * scope on the Management API (see `Auth0Bindings`). Auth0 scopes are
 * tenant-wide per object type: the token is not limited to one object.
 *
 * Calls `GET /users/{id}/logs`. The request and response are the Management
 * API's, as `@distilled.cloud/auth0` types them (`GetLogsByUserRequest`).
 *
 * ### List user logs
 * **Example:** From a Worker
 * ```typescript
 * Effect.gen(function* () {
 *   const listUserLogs = yield* Auth0.ListUserLogs();
 *   return {
 *     fetch: Effect.gen(function* () {
 *       const result = yield* listUserLogs({ id: "auth0|5f7c8ec7c33c6c004bbafe82" });
 *       return yield* HttpServerResponse.json(result ?? {});
 *     }).pipe(Effect.orDie),
 *   };
 * }).pipe(Effect.provide(Auth0.ListUserLogsHttp));
 * ```
 *
 * @binding
 * @product User Management
 */
export interface ListUserLogs extends Binding.Service<
  ListUserLogs,
  "Auth0.ListUserLogs",
  () => Effect.Effect<ListUserLogsClient>
> {}

export const ListUserLogs = Binding.Service<ListUserLogs>("Auth0.ListUserLogs");

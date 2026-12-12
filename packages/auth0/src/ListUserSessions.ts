import type * as auth0 from "@distilled.cloud/auth0";
import * as Binding from "alchemy/Binding";
import type * as Effect from "effect/Effect";
import type { OperationClient } from "./internal/OperationClient.ts";

/** The runtime client of {@link ListUserSessions}. */
export type ListUserSessionsClient = OperationClient<typeof auth0.getSessionsForUser, never>;

/**
 * Get sessions for user. Retrieve details for a user's sessions.
 *
 * It is tenant-level: bind it with no resource and pass the whole request.
 * The client also has `.pages` and `.items`, which stream every page of the
 * result as it is read.
 *
 * The host gets its own Machine to Machine application with the
 * `read:sessions` scope on the Management API (see `Auth0Bindings`). Auth0
 * scopes are tenant-wide per object type: the token is not limited to one
 * object.
 *
 * Calls `GET /users/{user_id}/sessions`. The request and response are the
 * Management API's, as `@distilled.cloud/auth0` types them
 * (`GetSessionsForUserRequest`).
 *
 * ### List user sessions
 * **Example:** From a Worker
 * ```typescript
 * Effect.gen(function* () {
 *   const listUserSessions = yield* Auth0.ListUserSessions();
 *   return {
 *     fetch: Effect.gen(function* () {
 *       const result = yield* listUserSessions({ user_id: "auth0|5f7c8ec7c33c6c004bbafe82" });
 *       return yield* HttpServerResponse.json(result ?? {});
 *     }).pipe(Effect.orDie),
 *   };
 * }).pipe(Effect.provide(Auth0.ListUserSessionsHttp));
 * ```
 *
 * @binding
 * @product User Management
 */
export interface ListUserSessions extends Binding.Service<
  ListUserSessions,
  "Auth0.ListUserSessions",
  () => Effect.Effect<ListUserSessionsClient>
> {}

export const ListUserSessions = Binding.Service<ListUserSessions>("Auth0.ListUserSessions");

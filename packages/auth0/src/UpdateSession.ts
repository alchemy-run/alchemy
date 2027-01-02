import type * as auth0 from "@distilled.cloud/auth0";
import * as Binding from "alchemy/Binding";
import type * as Effect from "effect/Effect";
import type { OperationClient } from "./internal/OperationClient.ts";

/** The runtime client of {@link UpdateSession}. */
export type UpdateSessionClient = OperationClient<typeof auth0.updateSession, never>;

/**
 * Update session. Update session information.
 *
 * It is tenant-level: bind it with no resource and pass the whole request.
 *
 * The host gets its own Machine to Machine application with the
 * `update:sessions` scope on the Management API (see `Auth0Bindings`). Auth0
 * scopes are tenant-wide per object type: the token is not limited to one
 * object.
 *
 * Calls `PATCH /sessions/{id}`. The request and response are the Management
 * API's, as `@distilled.cloud/auth0` types them (`UpdateSessionRequest`).
 *
 * ### Update session
 * **Example:** From a Worker
 * ```typescript
 * Effect.gen(function* () {
 *   const updateSession = yield* Auth0.UpdateSession();
 *   return {
 *     fetch: Effect.gen(function* () {
 *       const result = yield* updateSession({
 *         id: "MJW8Q3U7cQdJqNvK3bTnEmQe1Zm4hJr2",
 *         session_metadata: { device: "kiosk" },
 *       });
 *       return yield* HttpServerResponse.json(result ?? {});
 *     }).pipe(Effect.orDie),
 *   };
 * }).pipe(Effect.provide(Auth0.UpdateSessionHttp));
 * ```
 *
 * @binding
 * @product User Management
 */
export interface UpdateSession extends Binding.Service<
  UpdateSession,
  "Auth0.UpdateSession",
  () => Effect.Effect<UpdateSessionClient>
> {}

export const UpdateSession = Binding.Service<UpdateSession>("Auth0.UpdateSession");

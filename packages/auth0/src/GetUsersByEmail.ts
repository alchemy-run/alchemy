import type * as auth0 from "@distilled.cloud/auth0";
import * as Binding from "alchemy/Binding";
import type * as Effect from "effect/Effect";
import type { OperationClient } from "./internal/OperationClient.ts";

/** The runtime client of {@link GetUsersByEmail}. */
export type GetUsersByEmailClient = OperationClient<typeof auth0.getUsersByEmail, never>;

/**
 * Search Users by Email. Find users by email. If Auth0 is the identity
 * provider (idP), the email address associated with a user is saved in lower
 * case, regardless of how you initially provided it.
 *
 * It is tenant-level: bind it with no resource and pass the whole request.
 *
 * The host gets its own Machine to Machine application with the `read:users`
 * scope on the Management API (see `Auth0Bindings`). Auth0 scopes are
 * tenant-wide per object type: the token is not limited to one object.
 *
 * Calls `GET /users-by-email`. The request and response are the Management
 * API's, as `@distilled.cloud/auth0` types them (`GetUsersByEmailRequest`).
 *
 * ### Get users by email
 * **Example:** From a Worker
 * ```typescript
 * Effect.gen(function* () {
 *   const getUsersByEmail = yield* Auth0.GetUsersByEmail();
 *   return {
 *     fetch: Effect.gen(function* () {
 *       const result = yield* getUsersByEmail({ email: "…" });
 *       return yield* HttpServerResponse.json(result ?? {});
 *     }).pipe(Effect.orDie),
 *   };
 * }).pipe(Effect.provide(Auth0.GetUsersByEmailHttp));
 * ```
 *
 * @binding
 * @product User Management
 */
export interface GetUsersByEmail extends Binding.Service<
  GetUsersByEmail,
  "Auth0.GetUsersByEmail",
  () => Effect.Effect<GetUsersByEmailClient>
> {}

export const GetUsersByEmail = Binding.Service<GetUsersByEmail>("Auth0.GetUsersByEmail");

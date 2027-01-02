import type * as auth0 from "@distilled.cloud/auth0";
import * as Binding from "alchemy/Binding";
import type * as Effect from "effect/Effect";
import type { OperationClient } from "./internal/OperationClient.ts";

/** The runtime client of {@link InvalidateUserRememberBrowser}. */
export type InvalidateUserRememberBrowserClient = OperationClient<
  typeof auth0.postInvalidateRememberBrowser,
  never
>;

/**
 * Invalidate All Remembered Browsers for Multi-factor Authentication (MFA).
 * Invalidate all remembered browsers across all [authentication
 * factors](https://auth0.com/docs/multifactor-authentication) for a user.
 *
 * It is tenant-level: bind it with no resource and pass the whole request.
 *
 * The host gets its own Machine to Machine application with the
 * `update:users` scope on the Management API (see `Auth0Bindings`). Auth0
 * scopes are tenant-wide per object type: the token is not limited to one
 * object.
 *
 * Calls `POST /users/{id}/multifactor/actions/invalidate-remember-browser`.
 * The request and response are the Management API's, as
 * `@distilled.cloud/auth0` types them
 * (`PostInvalidateRememberBrowserRequest`).
 *
 * ### Invalidate user remember browser
 * **Example:** From a Worker
 * ```typescript
 * Effect.gen(function* () {
 *   const invalidateUserRememberBrowser = yield* Auth0.InvalidateUserRememberBrowser();
 *   return {
 *     fetch: Effect.gen(function* () {
 *       const result = yield* invalidateUserRememberBrowser({ id: "auth0|5f7c8ec7c33c6c004bbafe82" });
 *       return yield* HttpServerResponse.json(result ?? {});
 *     }).pipe(Effect.orDie),
 *   };
 * }).pipe(Effect.provide(Auth0.InvalidateUserRememberBrowserHttp));
 * ```
 *
 * @binding
 * @product User Management
 */
export interface InvalidateUserRememberBrowser extends Binding.Service<
  InvalidateUserRememberBrowser,
  "Auth0.InvalidateUserRememberBrowser",
  () => Effect.Effect<InvalidateUserRememberBrowserClient>
> {}

export const InvalidateUserRememberBrowser = Binding.Service<InvalidateUserRememberBrowser>(
  "Auth0.InvalidateUserRememberBrowser",
);

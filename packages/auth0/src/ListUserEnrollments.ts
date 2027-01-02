import type * as auth0 from "@distilled.cloud/auth0";
import * as Binding from "alchemy/Binding";
import type * as Effect from "effect/Effect";
import type { OperationClient } from "./internal/OperationClient.ts";

/** The runtime client of {@link ListUserEnrollments}. */
export type ListUserEnrollmentsClient = OperationClient<typeof auth0.getEnrollments, never>;

/**
 * Get the First Confirmed Multi-factor Authentication (MFA) Enrollment.
 * Retrieve the first [multi-factor
 * authentication](https://auth0.com/docs/secure/multi-factor-authentication/multi-factor-authentication-factors)
 * enrollment that a specific user has confirmed.
 *
 * It is tenant-level: bind it with no resource and pass the whole request.
 *
 * The host gets its own Machine to Machine application with the `read:users`
 * scope on the Management API (see `Auth0Bindings`). Auth0 scopes are
 * tenant-wide per object type: the token is not limited to one object.
 *
 * Calls `GET /users/{id}/enrollments`. The request and response are the
 * Management API's, as `@distilled.cloud/auth0` types them
 * (`GetEnrollmentsRequest`).
 *
 * ### List user enrollments
 * **Example:** From a Worker
 * ```typescript
 * Effect.gen(function* () {
 *   const listUserEnrollments = yield* Auth0.ListUserEnrollments();
 *   return {
 *     fetch: Effect.gen(function* () {
 *       const result = yield* listUserEnrollments({ id: "auth0|5f7c8ec7c33c6c004bbafe82" });
 *       return yield* HttpServerResponse.json(result ?? {});
 *     }).pipe(Effect.orDie),
 *   };
 * }).pipe(Effect.provide(Auth0.ListUserEnrollmentsHttp));
 * ```
 *
 * @binding
 * @product User Management
 */
export interface ListUserEnrollments extends Binding.Service<
  ListUserEnrollments,
  "Auth0.ListUserEnrollments",
  () => Effect.Effect<ListUserEnrollmentsClient>
> {}

export const ListUserEnrollments = Binding.Service<ListUserEnrollments>(
  "Auth0.ListUserEnrollments",
);

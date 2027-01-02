import type * as auth0 from "@distilled.cloud/auth0";
import * as Binding from "alchemy/Binding";
import type * as Effect from "effect/Effect";
import type { OperationClient } from "./internal/OperationClient.ts";

/** The runtime client of {@link DeleteGuardianEnrollment}. */
export type DeleteGuardianEnrollmentClient = OperationClient<
  typeof auth0.deleteEnrollmentsById,
  never
>;

/**
 * Delete a multi-factor authentication enrollment. Remove a specific
 * multi-factor authentication (MFA) enrollment from a user's account. This
 * allows the user to re-enroll with MFA. For more information, review [Reset
 * User Multi-Factor Authentication and Recovery
 * Codes](https://auth0.com/docs/secure/multi-factor-authentication/reset-user-mfa).
 *
 * It is tenant-level: bind it with no resource and pass the whole request.
 *
 * The host gets its own Machine to Machine application with the
 * `delete:guardian_enrollments` scope on the Management API (see
 * `Auth0Bindings`). Auth0 scopes are tenant-wide per object type: the token
 * is not limited to one object.
 *
 * Calls `DELETE /guardian/enrollments/{id}`. The request and response are
 * the Management API's, as `@distilled.cloud/auth0` types them
 * (`DeleteEnrollmentsByIdRequest`).
 *
 * ### Delete guardian enrollment
 * **Example:** From a Worker
 * ```typescript
 * Effect.gen(function* () {
 *   const deleteGuardianEnrollment = yield* Auth0.DeleteGuardianEnrollment();
 *   return {
 *     fetch: Effect.gen(function* () {
 *       const result = yield* deleteGuardianEnrollment({ id: "dev_0123456789abcdef" });
 *       return yield* HttpServerResponse.json(result ?? {});
 *     }).pipe(Effect.orDie),
 *   };
 * }).pipe(Effect.provide(Auth0.DeleteGuardianEnrollmentHttp));
 * ```
 *
 * @binding
 * @product Multi-factor Authentication
 */
export interface DeleteGuardianEnrollment extends Binding.Service<
  DeleteGuardianEnrollment,
  "Auth0.DeleteGuardianEnrollment",
  () => Effect.Effect<DeleteGuardianEnrollmentClient>
> {}

export const DeleteGuardianEnrollment = Binding.Service<DeleteGuardianEnrollment>(
  "Auth0.DeleteGuardianEnrollment",
);

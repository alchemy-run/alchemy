import type * as auth0 from "@distilled.cloud/auth0";
import * as Binding from "alchemy/Binding";
import type * as Effect from "effect/Effect";
import type { OperationClient } from "./internal/OperationClient.ts";

/** The runtime client of {@link GetGuardianEnrollment}. */
export type GetGuardianEnrollmentClient = OperationClient<typeof auth0.getEnrollmentsById, never>;

/**
 * Get a multi-factor authentication enrollment. Retrieve details, such as
 * status and type, for a specific multi-factor authentication enrollment
 * registered to a user account.
 *
 * It is tenant-level: bind it with no resource and pass the whole request.
 *
 * The host gets its own Machine to Machine application with the
 * `read:guardian_enrollments` scope on the Management API (see
 * `Auth0Bindings`). Auth0 scopes are tenant-wide per object type: the token
 * is not limited to one object.
 *
 * Calls `GET /guardian/enrollments/{id}`. The request and response are the
 * Management API's, as `@distilled.cloud/auth0` types them
 * (`GetEnrollmentsByIdRequest`).
 *
 * ### Get guardian enrollment
 * **Example:** From a Worker
 * ```typescript
 * Effect.gen(function* () {
 *   const getGuardianEnrollment = yield* Auth0.GetGuardianEnrollment();
 *   return {
 *     fetch: Effect.gen(function* () {
 *       const result = yield* getGuardianEnrollment({ id: "dev_0123456789abcdef" });
 *       return yield* HttpServerResponse.json(result ?? {});
 *     }).pipe(Effect.orDie),
 *   };
 * }).pipe(Effect.provide(Auth0.GetGuardianEnrollmentHttp));
 * ```
 *
 * @binding
 * @product Multi-factor Authentication
 */
export interface GetGuardianEnrollment extends Binding.Service<
  GetGuardianEnrollment,
  "Auth0.GetGuardianEnrollment",
  () => Effect.Effect<GetGuardianEnrollmentClient>
> {}

export const GetGuardianEnrollment = Binding.Service<GetGuardianEnrollment>(
  "Auth0.GetGuardianEnrollment",
);

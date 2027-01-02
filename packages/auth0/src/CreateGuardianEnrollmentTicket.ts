import type * as auth0 from "@distilled.cloud/auth0";
import * as Binding from "alchemy/Binding";
import type * as Effect from "effect/Effect";
import type { OperationClient } from "./internal/OperationClient.ts";

/** The runtime client of {@link CreateGuardianEnrollmentTicket}. */
export type CreateGuardianEnrollmentTicketClient = OperationClient<typeof auth0.postTicket, never>;

/**
 * Create a multi-factor authentication enrollment ticket. Create a
 * [multi-factor authentication (MFA) enrollment
 * ticket](https://auth0.com/docs/secure/multi-factor-authentication/auth0-guardian/create-custom-enrollment-tickets),
 * and optionally send an email with the created ticket to a given user.
 * Enrollment tickets can specify which factor users must enroll with or
 * allow existing MFA users to enroll in additional factors.
 *
 * It is tenant-level: bind it with no resource and pass the whole request.
 *
 * The host gets its own Machine to Machine application with the
 * `create:guardian_enrollment_tickets` scope on the Management API (see
 * `Auth0Bindings`). Auth0 scopes are tenant-wide per object type: the token
 * is not limited to one object.
 *
 * Calls `POST /guardian/enrollments/ticket`. The request and response are
 * the Management API's, as `@distilled.cloud/auth0` types them
 * (`PostTicketRequest`).
 *
 * ### Create guardian enrollment ticket
 * **Example:** From a Worker
 * ```typescript
 * Effect.gen(function* () {
 *   const createGuardianEnrollmentTicket = yield* Auth0.CreateGuardianEnrollmentTicket();
 *   return {
 *     fetch: Effect.gen(function* () {
 *       const result = yield* createGuardianEnrollmentTicket({ user_id: "auth0|5f7c8ec7c33c6c004bbafe82" });
 *       return yield* HttpServerResponse.json(result ?? {});
 *     }).pipe(Effect.orDie),
 *   };
 * }).pipe(Effect.provide(Auth0.CreateGuardianEnrollmentTicketHttp));
 * ```
 *
 * @binding
 * @product Multi-factor Authentication
 */
export interface CreateGuardianEnrollmentTicket extends Binding.Service<
  CreateGuardianEnrollmentTicket,
  "Auth0.CreateGuardianEnrollmentTicket",
  () => Effect.Effect<CreateGuardianEnrollmentTicketClient>
> {}

export const CreateGuardianEnrollmentTicket = Binding.Service<CreateGuardianEnrollmentTicket>(
  "Auth0.CreateGuardianEnrollmentTicket",
);

import type * as auth0 from "@distilled.cloud/auth0";
import * as Binding from "alchemy/Binding";
import type * as Effect from "effect/Effect";
import type { OperationClient } from "./internal/OperationClient.ts";

/** The runtime client of {@link CreateEmailVerificationTicket}. */
export type CreateEmailVerificationTicketClient = OperationClient<
  typeof auth0.postEmailVerification,
  never
>;

/**
 * Create an email verification ticket. Create an email verification ticket
 * for a given user. An email verification ticket is a generated URL that the
 * user can consume to verify their email address.
 *
 * It is tenant-level: bind it with no resource and pass the whole request.
 *
 * The host gets its own Machine to Machine application with the
 * `create:user_tickets` scope on the Management API (see `Auth0Bindings`).
 * Auth0 scopes are tenant-wide per object type: the token is not limited to
 * one object.
 *
 * Calls `POST /tickets/email-verification`. The request and response are the
 * Management API's, as `@distilled.cloud/auth0` types them
 * (`PostEmailVerificationRequest`).
 *
 * ### Create email verification ticket
 * **Example:** From a Worker
 * ```typescript
 * Effect.gen(function* () {
 *   const createEmailVerificationTicket = yield* Auth0.CreateEmailVerificationTicket();
 *   return {
 *     fetch: Effect.gen(function* () {
 *       const result = yield* createEmailVerificationTicket({ user_id: "auth0|5f7c8ec7c33c6c004bbafe82" });
 *       return yield* HttpServerResponse.json(result ?? {});
 *     }).pipe(Effect.orDie),
 *   };
 * }).pipe(Effect.provide(Auth0.CreateEmailVerificationTicketHttp));
 * ```
 *
 * @binding
 * @product User Management
 */
export interface CreateEmailVerificationTicket extends Binding.Service<
  CreateEmailVerificationTicket,
  "Auth0.CreateEmailVerificationTicket",
  () => Effect.Effect<CreateEmailVerificationTicketClient>
> {}

export const CreateEmailVerificationTicket = Binding.Service<CreateEmailVerificationTicket>(
  "Auth0.CreateEmailVerificationTicket",
);

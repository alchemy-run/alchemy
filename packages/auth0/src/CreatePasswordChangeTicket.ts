import type * as auth0 from "@distilled.cloud/auth0";
import * as Binding from "alchemy/Binding";
import type * as Effect from "effect/Effect";
import type { OperationClient } from "./internal/OperationClient.ts";

/** The runtime client of {@link CreatePasswordChangeTicket}. */
export type CreatePasswordChangeTicketClient = OperationClient<
  typeof auth0.postPasswordChange,
  never
>;

/**
 * Create a password change ticket. Create a password change ticket for a
 * given user. A password change ticket is a generated URL that the user can
 * consume to start a reset password flow.
 *
 * It is tenant-level: bind it with no resource and pass the whole request.
 *
 * The host gets its own Machine to Machine application with the
 * `create:user_tickets` scope on the Management API (see `Auth0Bindings`).
 * Auth0 scopes are tenant-wide per object type: the token is not limited to
 * one object.
 *
 * Calls `POST /tickets/password-change`. The request and response are the
 * Management API's, as `@distilled.cloud/auth0` types them
 * (`PostPasswordChangeRequest`).
 *
 * ### Create password change ticket
 * **Example:** From a Worker
 * ```typescript
 * Effect.gen(function* () {
 *   const createPasswordChangeTicket = yield* Auth0.CreatePasswordChangeTicket();
 *   return {
 *     fetch: Effect.gen(function* () {
 *       const result = yield* createPasswordChangeTicket({
 *         user_id: "auth0|5f7c8ec7c33c6c004bbafe82",
 *         result_url: "https://example.com/login",
 *       });
 *       return yield* HttpServerResponse.json(result ?? {});
 *     }).pipe(Effect.orDie),
 *   };
 * }).pipe(Effect.provide(Auth0.CreatePasswordChangeTicketHttp));
 * ```
 *
 * @binding
 * @product User Management
 */
export interface CreatePasswordChangeTicket extends Binding.Service<
  CreatePasswordChangeTicket,
  "Auth0.CreatePasswordChangeTicket",
  () => Effect.Effect<CreatePasswordChangeTicketClient>
> {}

export const CreatePasswordChangeTicket = Binding.Service<CreatePasswordChangeTicket>(
  "Auth0.CreatePasswordChangeTicket",
);

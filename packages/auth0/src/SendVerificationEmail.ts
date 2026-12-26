import type * as auth0 from "@distilled.cloud/auth0";
import * as Binding from "alchemy/Binding";
import type * as Effect from "effect/Effect";
import type { Client } from "./Client.ts";
import type { OperationClient } from "./internal/OperationClient.ts";

/** The runtime client of {@link SendVerificationEmail}. */
export type SendVerificationEmailClient = OperationClient<
  typeof auth0.postVerificationEmail,
  "client_id"
>;

/**
 * Send an email address verification email. Send an email to the specified
 * user that asks them to click a link to [verify their email
 * address](https://auth0.com/docs/email/custom#verification-email).
 *
 * Bind it to the application; the returned client fills `client_id` with the
 * application's ID and takes the rest of the request.
 *
 * The host gets its own Machine to Machine application with the
 * `update:users` scope on the Management API (see `Auth0Bindings`). Auth0
 * scopes are tenant-wide per object type: the token is not limited to one
 * object.
 *
 * Calls `POST /jobs/verification-email`. The request and response are the
 * Management API's, as `@distilled.cloud/auth0` types them
 * (`PostVerificationEmailRequest`).
 *
 * ### Send verification email
 * **Example:** From a Worker
 * ```typescript
 * Effect.gen(function* () {
 *   const sendVerificationEmail = yield* Auth0.SendVerificationEmail(MyClient);
 *   return {
 *     fetch: Effect.gen(function* () {
 *       const result = yield* sendVerificationEmail({ user_id: "auth0|5f7c8ec7c33c6c004bbafe82" });
 *       return yield* HttpServerResponse.json(result ?? {});
 *     }).pipe(Effect.orDie),
 *   };
 * }).pipe(Effect.provide(Auth0.SendVerificationEmailHttp));
 * ```
 *
 * @binding
 * @product User Management
 */
export interface SendVerificationEmail extends Binding.Service<
  SendVerificationEmail,
  "Auth0.SendVerificationEmail",
  (client: Client) => Effect.Effect<SendVerificationEmailClient>
> {}

export const SendVerificationEmail = Binding.Service<SendVerificationEmail>(
  "Auth0.SendVerificationEmail",
);

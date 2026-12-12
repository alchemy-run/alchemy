import type * as auth0 from "@distilled.cloud/auth0";
import * as Binding from "alchemy/Binding";
import type * as Effect from "effect/Effect";
import type { OperationClient } from "./internal/OperationClient.ts";
import type { SelfServiceProfile } from "./SelfServiceProfile.ts";

/** The runtime client of {@link RevokeSsoTicket}. */
export type RevokeSsoTicketClient = OperationClient<typeof auth0.postRevoke, "profileId">;

/**
 * Revoke a Self-Service Enterprise Configuration access ticket. Revokes a
 * Self-Service Enterprise Configuration access ticket and invalidates
 * associated sessions. The ticket will no longer be accepted to initiate a
 * Self-Service Enterprise Configuration session. If any users have already
 * started a session through this ticket, their session will be terminated.
 *
 * Bind it to the self-service profile; the returned client fills `profileId`
 * with the self-service profile's ID and takes the rest of the request.
 *
 * The host gets its own Machine to Machine application with the
 * `delete:sso_access_tickets` scope on the Management API (see
 * `Auth0Bindings`). Auth0 scopes are tenant-wide per object type: the token
 * is not limited to one object.
 *
 * Calls `POST /self-service-profiles/{profileId}/sso-ticket/{id}/revoke`.
 * The request and response are the Management API's, as
 * `@distilled.cloud/auth0` types them (`PostRevokeRequest`).
 *
 * ### Revoke sso ticket
 * **Example:** From a Worker
 * ```typescript
 * Effect.gen(function* () {
 *   const revokeSsoTicket = yield* Auth0.RevokeSsoTicket(MySelfServiceProfile);
 *   return {
 *     fetch: Effect.gen(function* () {
 *       const result = yield* revokeSsoTicket({ id: "pFL0cCQHEcz5Wl7TRvvM9Gcrd0Y3j2SP" });
 *       return yield* HttpServerResponse.json(result ?? {});
 *     }).pipe(Effect.orDie),
 *   };
 * }).pipe(Effect.provide(Auth0.RevokeSsoTicketHttp));
 * ```
 *
 * @binding
 * @product Enterprise Connections
 */
export interface RevokeSsoTicket extends Binding.Service<
  RevokeSsoTicket,
  "Auth0.RevokeSsoTicket",
  (profile: SelfServiceProfile) => Effect.Effect<RevokeSsoTicketClient>
> {}

export const RevokeSsoTicket = Binding.Service<RevokeSsoTicket>("Auth0.RevokeSsoTicket");

import type * as auth0 from "@distilled.cloud/auth0";
import * as Binding from "alchemy/Binding";
import type * as Effect from "effect/Effect";
import type { OperationClient } from "./internal/OperationClient.ts";
import type { SelfServiceProfile } from "./SelfServiceProfile.ts";

/** The runtime client of {@link CreateSsoTicket}. */
export type CreateSsoTicketClient = OperationClient<typeof auth0.postSsoTicket, "id">;

/**
 * Create an access ticket to initiate the Self-Service Enterprise
 * Configuration flow. Creates an access ticket to initiate the Self-Service
 * Enterprise Configuration flow using a self-service profile.
 *
 * Bind it to the self-service profile; the returned client fills `id` with
 * the self-service profile's ID and takes the rest of the request.
 *
 * The host gets its own Machine to Machine application with the
 * `create:sso_access_tickets` scope on the Management API (see
 * `Auth0Bindings`). Auth0 scopes are tenant-wide per object type: the token
 * is not limited to one object.
 *
 * Calls `POST /self-service-profiles/{id}/sso-ticket`. The request and
 * response are the Management API's, as `@distilled.cloud/auth0` types them
 * (`PostSsoTicketRequest`).
 *
 * ### Create sso ticket
 * **Example:** From a Worker
 * ```typescript
 * Effect.gen(function* () {
 *   const createSsoTicket = yield* Auth0.CreateSsoTicket(MySelfServiceProfile);
 *   return {
 *     fetch: Effect.gen(function* () {
 *       const result = yield* createSsoTicket({ connection_config: { name: "acme-sso" } });
 *       return yield* HttpServerResponse.json(result ?? {});
 *     }).pipe(Effect.orDie),
 *   };
 * }).pipe(Effect.provide(Auth0.CreateSsoTicketHttp));
 * ```
 *
 * @binding
 * @product Enterprise Connections
 */
export interface CreateSsoTicket extends Binding.Service<
  CreateSsoTicket,
  "Auth0.CreateSsoTicket",
  (profile: SelfServiceProfile) => Effect.Effect<CreateSsoTicketClient>
> {}

export const CreateSsoTicket = Binding.Service<CreateSsoTicket>("Auth0.CreateSsoTicket");

import type * as auth0 from "@distilled.cloud/auth0";
import * as Binding from "alchemy/Binding";
import type * as Effect from "effect/Effect";
import type { Connection } from "./Connection.ts";
import type { OperationClient } from "./internal/OperationClient.ts";

/** The runtime client of {@link GetConnectionStatus}. */
export type GetConnectionStatusClient = OperationClient<typeof auth0.getStatus, "id">;

/**
 * Check connection status. Retrieves the status of an ad/ldap connection
 * referenced by its `ID`. `200 OK` http status code response is returned
 * when the connection is online, otherwise a `404` status code is returned
 * along with an error message.
 *
 * Bind it to the connection; the returned client fills `id` with the
 * connection's ID and takes the rest of the request.
 *
 * The host gets its own Machine to Machine application with the
 * `read:connections` scope on the Management API (see `Auth0Bindings`).
 * Auth0 scopes are tenant-wide per object type: the token is not limited to
 * one object.
 *
 * An AD/LDAP connection no connector serves fails with
 * `ConnectionConnectorNotConnected`; other strategies fail with `BadRequest`
 * ("Invalid strategy").
 *
 * Calls `GET /connections/{id}/status`. The request and response are the
 * Management API's, as `@distilled.cloud/auth0` types them
 * (`GetStatusRequest`).
 *
 * ### Get connection status
 * **Example:** From a Worker
 * ```typescript
 * Effect.gen(function* () {
 *   const getConnectionStatus = yield* Auth0.GetConnectionStatus(MyConnection);
 *   return {
 *     fetch: Effect.gen(function* () {
 *       const result = yield* getConnectionStatus();
 *       return yield* HttpServerResponse.json(result ?? {});
 *     }).pipe(Effect.orDie),
 *   };
 * }).pipe(Effect.provide(Auth0.GetConnectionStatusHttp));
 * ```
 *
 * @binding
 * @product Authentication
 */
export interface GetConnectionStatus extends Binding.Service<
  GetConnectionStatus,
  "Auth0.GetConnectionStatus",
  (connection: Connection) => Effect.Effect<GetConnectionStatusClient>
> {}

export const GetConnectionStatus = Binding.Service<GetConnectionStatus>(
  "Auth0.GetConnectionStatus",
);

import type * as auth0 from "@distilled.cloud/auth0";
import * as Binding from "alchemy/Binding";
import type * as Effect from "effect/Effect";
import type { Connection } from "./Connection.ts";
import type { OperationClient } from "./internal/OperationClient.ts";

/** The runtime client of {@link RotateConnectionKey}. */
export type RotateConnectionKeyClient = OperationClient<typeof auth0.postRotate, "id">;

/**
 * Rotate connection keys. Rotates the connection keys for the Okta, OIDC, or
 * SAML (samlp) connection strategies.
 *
 * Bind it to the connection; the returned client fills `id` with the
 * connection's ID and takes the rest of the request.
 *
 * The host gets its own Machine to Machine application with the
 * `create:connections_keys` and `update:connections_keys` scopes on the
 * Management API (see `Auth0Bindings`); Auth0 requires both. Auth0 scopes
 * are tenant-wide per object type: the token is not limited to one object.
 *
 * Rotations draw on the tenant's daily connection-keys quota (shared with
 * provisioning keys); past it the call fails with
 * `ConnectionKeysLimitReached`, which a retry doesn't clear until the next
 * day.
 *
 * Calls `POST /connections/{id}/keys/rotate`. The request and response are
 * the Management API's, as `@distilled.cloud/auth0` types them
 * (`PostRotateRequest`).
 *
 * ### Rotate connection key
 * **Example:** From a Worker
 * ```typescript
 * Effect.gen(function* () {
 *   const rotateConnectionKey = yield* Auth0.RotateConnectionKey(MyConnection);
 *   return {
 *     fetch: Effect.gen(function* () {
 *       const result = yield* rotateConnectionKey();
 *       return yield* HttpServerResponse.json(result ?? {});
 *     }).pipe(Effect.orDie),
 *   };
 * }).pipe(Effect.provide(Auth0.RotateConnectionKeyHttp));
 * ```
 *
 * @binding
 * @product Authentication
 */
export interface RotateConnectionKey extends Binding.Service<
  RotateConnectionKey,
  "Auth0.RotateConnectionKey",
  (connection: Connection) => Effect.Effect<RotateConnectionKeyClient>
> {}

export const RotateConnectionKey = Binding.Service<RotateConnectionKey>(
  "Auth0.RotateConnectionKey",
);

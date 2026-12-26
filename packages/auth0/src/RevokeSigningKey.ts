import type * as auth0 from "@distilled.cloud/auth0";
import * as Binding from "alchemy/Binding";
import type * as Effect from "effect/Effect";
import type { OperationClient } from "./internal/OperationClient.ts";

/** The runtime client of {@link RevokeSigningKey}. */
export type RevokeSigningKeyClient = OperationClient<typeof auth0.putSigningKeys, never>;

/**
 * Revoke an Application Signing Key by its key id. Revoke the application
 * signing key with the given ID.
 *
 * It is tenant-level: bind it with no resource and pass the whole request.
 *
 * The host gets its own Machine to Machine application with the
 * `update:signing_keys` scope on the Management API (see `Auth0Bindings`).
 * Auth0 scopes are tenant-wide per object type: the token is not limited to
 * one object.
 *
 * Calls `PUT /keys/signing/{kid}/revoke`. The request and response are the
 * Management API's, as `@distilled.cloud/auth0` types them
 * (`PutSigningKeysRequest`).
 *
 * ### Revoke signing key
 * **Example:** From a Worker
 * ```typescript
 * Effect.gen(function* () {
 *   const revokeSigningKey = yield* Auth0.RevokeSigningKey();
 *   return {
 *     fetch: Effect.gen(function* () {
 *       const result = yield* revokeSigningKey({ kid: "21hi274Rp02112mgkUGma" });
 *       return yield* HttpServerResponse.json(result ?? {});
 *     }).pipe(Effect.orDie),
 *   };
 * }).pipe(Effect.provide(Auth0.RevokeSigningKeyHttp));
 * ```
 *
 * @binding
 * @product Security
 */
export interface RevokeSigningKey extends Binding.Service<
  RevokeSigningKey,
  "Auth0.RevokeSigningKey",
  () => Effect.Effect<RevokeSigningKeyClient>
> {}

export const RevokeSigningKey = Binding.Service<RevokeSigningKey>("Auth0.RevokeSigningKey");

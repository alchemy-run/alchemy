import type * as auth0 from "@distilled.cloud/auth0/unstable/auth0";
import * as Binding from "alchemy/Binding";
import type * as Effect from "effect/Effect";
import type { OperationClient } from "./internal/OperationClient.ts";

/** The runtime client of {@link DeleteUserConsentSigningKey}. */
export type DeleteUserConsentSigningKeyClient = OperationClient<
  typeof auth0.deleteUserConsentSigningKey,
  never
>;

/**
 * Delete a consent signing key by key ID. Remove a single consent signing
 * key for a user by its key identifier (kid). The operation is idempotent
 * and returns 204 whether or not the key existed.
 *
 * It is tenant-level: bind it with no resource and pass the whole request.
 *
 * The host gets its own Machine to Machine application with the
 * `update:users` scope on the Management API (see `Auth0Bindings`). Auth0
 * scopes are tenant-wide per object type: the token is not limited to one
 * object.
 *
 * Calls `DELETE /users/{id}/consent-signing-keys/{kid}`. The request and
 * response are the Management API's, as `@distilled.cloud/auth0` types them
 * (`DeleteUserConsentSigningKeyRequest`). An Early Access operation: the
 * tenant must have the feature enabled.
 * Without it Auth0 answers 403 "This feature is not enabled for this
 * tenant.", typed as `ConsentSigningKeysNotEnabled`.
 *
 * ### Delete user consent signing key
 * **Example:** From a Worker
 * ```typescript
 * Effect.gen(function* () {
 *   const deleteUserConsentSigningKey = yield* Auth0.DeleteUserConsentSigningKey();
 *   return {
 *     fetch: Effect.gen(function* () {
 *       const result = yield* deleteUserConsentSigningKey({
 *         id: "auth0|5f7c8ec7c33c6c004bbafe82",
 *         kid: "key-1",
 *       });
 *       return yield* HttpServerResponse.json(result ?? {});
 *     }).pipe(Effect.orDie),
 *   };
 * }).pipe(Effect.provide(Auth0.DeleteUserConsentSigningKeyHttp));
 * ```
 *
 * @binding
 * @product User Management
 */
export interface DeleteUserConsentSigningKey extends Binding.Service<
  DeleteUserConsentSigningKey,
  "Auth0.DeleteUserConsentSigningKey",
  () => Effect.Effect<DeleteUserConsentSigningKeyClient>
> {}

export const DeleteUserConsentSigningKey = Binding.Service<DeleteUserConsentSigningKey>(
  "Auth0.DeleteUserConsentSigningKey",
);

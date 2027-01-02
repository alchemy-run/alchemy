import type * as auth0 from "@distilled.cloud/auth0/unstable/auth0";
import * as Binding from "alchemy/Binding";
import type * as Effect from "effect/Effect";
import type { OperationClient } from "./internal/OperationClient.ts";

/** The runtime client of {@link GetUserConsentSigningKey}. */
export type GetUserConsentSigningKeyClient = OperationClient<
  typeof auth0.getUserConsentSigningKey,
  never
>;

/**
 * Get a consent signing key by key ID. Retrieve a single consent signing key
 * for a user by its key identifier (kid). Returns 404 if the key does not
 * exist.
 *
 * It is tenant-level: bind it with no resource and pass the whole request.
 *
 * The host gets its own Machine to Machine application with the `read:users`
 * scope on the Management API (see `Auth0Bindings`). Auth0 scopes are
 * tenant-wide per object type: the token is not limited to one object.
 *
 * Calls `GET /users/{id}/consent-signing-keys/{kid}`. The request and
 * response are the Management API's, as `@distilled.cloud/auth0` types them
 * (`GetUserConsentSigningKeyRequest`). An Early Access operation: the tenant
 * must have the feature enabled.
 * Without it Auth0 answers 403 "This feature is not enabled for this
 * tenant.", typed as `ConsentSigningKeysNotEnabled`.
 *
 * ### Get user consent signing key
 * **Example:** From a Worker
 * ```typescript
 * Effect.gen(function* () {
 *   const getUserConsentSigningKey = yield* Auth0.GetUserConsentSigningKey();
 *   return {
 *     fetch: Effect.gen(function* () {
 *       const result = yield* getUserConsentSigningKey({
 *         id: "auth0|5f7c8ec7c33c6c004bbafe82",
 *         kid: "key-1",
 *       });
 *       return yield* HttpServerResponse.json(result ?? {});
 *     }).pipe(Effect.orDie),
 *   };
 * }).pipe(Effect.provide(Auth0.GetUserConsentSigningKeyHttp));
 * ```
 *
 * @binding
 * @product User Management
 */
export interface GetUserConsentSigningKey extends Binding.Service<
  GetUserConsentSigningKey,
  "Auth0.GetUserConsentSigningKey",
  () => Effect.Effect<GetUserConsentSigningKeyClient>
> {}

export const GetUserConsentSigningKey = Binding.Service<GetUserConsentSigningKey>(
  "Auth0.GetUserConsentSigningKey",
);

import type * as auth0 from "@distilled.cloud/auth0/unstable/auth0";
import * as Binding from "alchemy/Binding";
import type * as Effect from "effect/Effect";
import type { OperationClient } from "./internal/OperationClient.ts";

/** The runtime client of {@link ListUserConsentSigningKeys}. */
export type ListUserConsentSigningKeysClient = OperationClient<
  typeof auth0.getUserConsentSigningKeys,
  never
>;

/**
 * Get consent signing keys for a user. Retrieve all consent signing keys
 * registered for a user. Returns an empty `keys` array when the user has no
 * keys registered.
 *
 * It is tenant-level: bind it with no resource and pass the whole request.
 *
 * The host gets its own Machine to Machine application with the `read:users`
 * scope on the Management API (see `Auth0Bindings`). Auth0 scopes are
 * tenant-wide per object type: the token is not limited to one object.
 *
 * Calls `GET /users/{id}/consent-signing-keys`. The request and response are
 * the Management API's, as `@distilled.cloud/auth0` types them
 * (`GetUserConsentSigningKeysRequest`). An Early Access operation: the
 * tenant must have the feature enabled.
 * Without it Auth0 answers 403 "This feature is not enabled for this
 * tenant.", typed as `ConsentSigningKeysNotEnabled`.
 *
 * ### List user consent signing keys
 * **Example:** From a Worker
 * ```typescript
 * Effect.gen(function* () {
 *   const listUserConsentSigningKeys = yield* Auth0.ListUserConsentSigningKeys();
 *   return {
 *     fetch: Effect.gen(function* () {
 *       const result = yield* listUserConsentSigningKeys({ id: "auth0|5f7c8ec7c33c6c004bbafe82" });
 *       return yield* HttpServerResponse.json(result ?? {});
 *     }).pipe(Effect.orDie),
 *   };
 * }).pipe(Effect.provide(Auth0.ListUserConsentSigningKeysHttp));
 * ```
 *
 * @binding
 * @product User Management
 */
export interface ListUserConsentSigningKeys extends Binding.Service<
  ListUserConsentSigningKeys,
  "Auth0.ListUserConsentSigningKeys",
  () => Effect.Effect<ListUserConsentSigningKeysClient>
> {}

export const ListUserConsentSigningKeys = Binding.Service<ListUserConsentSigningKeys>(
  "Auth0.ListUserConsentSigningKeys",
);
